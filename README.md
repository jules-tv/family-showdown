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

1. Pick a pack (several each for kids and grown-ups, plus Everyone and Christmas) and a question.
2. Read it out and click "Show question, open buzzers". The first phone to buzz locks out the rest.
3. Click an answer to reveal it, or "Wrong answer" to pass to the other team.
   The top answer wins the face-off. Otherwise the other team gets one try, and the higher answer wins.
4. The winners start playing after 5 seconds. If they pass, click the other team's "plays" button.
   Each wrong answer adds an ✕. After three, the other team gets one guess to steal the points.
5. The points go to the winning team, the missed answers flip over, and the next round loads by itself.
   A gold ring marks the usual next button.

"Auto rounds" (top left) does step 5. The second-last round is worth double and the last one triple. Click "Wait" to
pause, or untick it to give points and change questions yourself.

## Speaker's phone

If someone else reads the questions, open the "Speaker" tab and have them scan that QR code. They see each question
(and all five in Fast Money) but never the answers. Don't show the code to players. To make a new link, stop the game,
delete `speaker-key.txt` (next to `saved-game.json`) and start it again.

## Fast Money

Starts after the last round for the team in the lead, or any time from the "Fast Money" tab.

1. Pick random kids or grown-up questions, or the current pack, then the team. Send player 2 out of the room. Click "Start the clock": player 1 has 25 seconds for five questions.
2. Read each question and click what they say (or press 1 to 8). Type anything not listed. P passes.
3. Reveal player 1's answers one by one, then click "Hide player 1's answers" before player 2 comes back in.
   Player 2 gets 30 seconds and can't repeat an answer.
   Then click "Show player 1's answers" and reveal player 2's one by one.
4. 200 points between them wins. It is a bonus and does not change the team scores.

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
