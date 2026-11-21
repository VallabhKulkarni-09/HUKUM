# Hukum

A real-time multiplayer web version of **Hukum** (also known as Court Piece or Rang), a four-player, two-versus-two trick-taking card game. The app is mobile-first, runs in any modern browser, and fills empty seats with computer players so you can always get a game going.

- **Play:** https://hukum-game.vercel.app
- **Server health check:** https://hukum.onrender.com/health (returns `OK`)

The server runs on Render's free plan, so the first connection after a quiet period can take up to a minute while the server wakes up.

---

## Contents

- [How the game works](#how-the-game-works)
- [Features](#features)
- [Tech stack](#tech-stack)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Checks](#checks)
- [Deployment](#deployment)
- [WebSocket protocol](#websocket-protocol)
- [Current limitations](#current-limitations)
- [Roadmap](#roadmap)
- [Credits](#credits)

---

## How the game works

### Basics

| | |
|---|---|
| Players | 4, in two fixed teams: **Team A** (seats 1 and 3) and **Team B** (seats 2 and 4) |
| Deck | 32 cards: A, K, Q, J, 10, 9, 8, 7 in each of the four suits |
| Card order | A > K > Q > J > 10 > 9 > 8 > 7 |
| Goal | First team to reach **+16**, or push the other team to **−16** |
| Scoring | Zero-sum: when one team gains X points, the other loses X |

### Opening toss

At the start of every match (rematches included), 12 face-down cards are spread on the table. All four players pick one at the same time within 10 seconds; anyone who doesn't pick gets a random card. The cards are then revealed together and scored (A = 8, K = 7, Q = 6, J = 5, 10 = 4, 9 = 3, 8 = 2, 7 = 1). The team with the **lower** total deals first, and the other team chooses the Hukum. Equal totals mean a fresh draw.

### A hand

1. **First deal.** The dealer gives everyone 4 cards.
2. **Vakkai.** Starting with the player after the dealer, each player whose 4 cards are **exactly 3 of one suit and 1 of another** may declare Vakkai or pass. Players with any other split are skipped.
3. **Hukum.** If nobody declares Vakkai, the player after the dealer picks the Hukum (trump) suit using only their first 4 cards.
4. **Second deal.** Everyone gets 4 more cards, for 8 each.
5. **Tricks.** The player after the Hukum chooser leads the first trick; the winner of each trick leads the next. You must follow the led suit if you can. If you can't, you may play any card, trump or not. The highest trump wins the trick; if no trump was played, the highest card of the led suit wins.

### Winning a hand

| Team | Target | Points |
|---|---|---|
| Hukum (trump) team | 5 tricks | +5 |
| Dealer team | 4 tricks | +10 |

The hand ends **the moment** either target is reached; the remaining cards are not played.

### Vakkai

A Vakkai declarer promises to win **4 tricks in a row on their own**. There is no trump and no second deal, the declarer leads every trick, and their partner sits out.

| Outcome | Points |
|---|---|
| Wins 4 tricks in a row | +8 to the declarer's team |
| Loses any trick | −16 to the declarer's team (the hand stops at once) |

### Who deals next

After each hand the team with the **negative** score deals, and the other team chooses Hukum. If the scores return to 0 : 0, the team that climbed back from negative deals. Teammates take turns dealing; a team's first deal of each match goes to a random member, and a Vakkai hand counts as a turn.

---

## Features

**Rooms and lobby**
- Create a room and get a 6-letter room code, or join one by code.
- Invite links in the form `https://hukum-game.vercel.app/<CODE>` open the Join dialog with the code already filled in. Copy and native Share are supported.
- Pick a team, request a team switch, and mark yourself ready.
- Fill empty seats with computer players, or remove them again.

**At the table**
- Interactive opening toss with all four players picking at once.
- Shuffle and deal animations, and a Hukum reveal where the chosen suit flies into the trump medal.
- Badges for the dealer (D), the Hukum chooser (H), Vakkai, bots and offline players.
- Only legal cards can be played; follow-suit is enforced by the server.
- Hand and match result screens, with Rematch and Home.
- Room chat with quick phrases.
- Music, sound effects and optional vibration, each adjustable in Settings. Reduced-motion preferences are respected.

**Leaving and coming back**
- Pressing Back in a room asks before leaving.
- Refreshing or reopening the tab puts you straight back in your seat.
- If you leave a running game, your seat is kept and your cards are played automatically. The home screen offers **Return to Game**.
- If the player who left owns a Vakkai or Hukum decision, the game pauses until they return.
- The room code is available during a game in Settings, together with Copy link, Share and Exit to Lobby.

---

## Tech stack

| Part | Technology |
|---|---|
| Client | React 19, TypeScript, Vite 7 |
| Styling | Plain component CSS with design tokens (`client/src/styles/tokens.css`); Fredoka and Lilita One fonts (SIL Open Font License) |
| Animation | GSAP for the shuffle, deal and Hukum reveal |
| Audio | A custom Web Audio engine with separate music and effects channels (`client/src/audio/soundManager.ts`) |
| Server | Node.js, TypeScript, [`ws`](https://github.com/websockets/ws) WebSockets, plain `http` for `/health` |
| Hosting | Client on Vercel, server on Render |

---

## Architecture

```text
Browser (React + Vite)
   │  one WebSocket connection, JSON messages
   ▼
Node.js server (ws + HTTP /health)
   MessageHandler  →  RoomManager  →  GameEngine (one per room)
```

- **Server-authoritative.** Every rule runs on the server. Clients only send intentions ("play this card", "choose this suit"); the server validates them and rejects anything illegal.
- **Private hands.** The public game state never contains other players' cards. Each player receives only their own hand. Toss cards stay hidden until all four players have picked.
- **Animations sit on top of state.** The server never waits for the client to animate. The client layers the deal and Hukum animations over the real state, and a client that joins mid-hand shows the current table without replaying them. The server only delays computer players so they don't play before the animations finish.
- **Computer players.** Bots use simple heuristics for Vakkai, Hukum and card choice (`server/src/game/BotStrategy.ts`). A disconnected player's cards are played automatically. If no humans are connected to a room, bots stop until someone returns.
- **In-memory state.** Rooms live in server memory. A server restart or redeploy ends all games in progress.

---

## Project structure

```text
.
├── client/                         React app (deployed to Vercel)
│   ├── public/audio/               Music and sound effects
│   ├── src/
│   │   ├── App.tsx                 Lobby or table, modals, Back-button handling
│   │   ├── hooks/useWebSocket.ts   The only network layer: connection, state, send helpers
│   │   ├── types.ts                Protocol types (kept in sync with server/src/types.ts)
│   │   ├── roomLink.ts             Invite links and per-tab room memory
│   │   ├── prefs.ts                Saved nickname and audio settings (localStorage)
│   │   ├── audio/                  Web Audio engine and vibration
│   │   ├── styles/tokens.css       Design tokens
│   │   └── components/
│   │       ├── Lobby.tsx           Home screen: nickname, New Game, Join Game
│   │       ├── WaitingRoom.tsx     Room code, seats, bots, teams, ready
│   │       ├── GameTable.tsx       Table, scoreboard, seats, tricks, results
│   │       ├── PlayerHand.tsx      Your hand
│   │       ├── ActionButtons.tsx   Vakkai and Hukum decision panels
│   │       ├── toss/               Opening toss
│   │       ├── deal/               Shuffle and deal animation
│   │       ├── hukum/              Hukum reveal animation and trump medal
│   │       ├── cards/              Card faces, backs and suit icons
│   │       ├── player/             Avatars
│   │       ├── shared/             Settings and invite helpers
│   │       ├── scene/              Lobby background and loader
│   │       └── ui/                 Modal and icons
│   └── vercel.json                 Single-page-app rewrite to index.html
├── server/                         Node.js game server (deployed to Render)
│   └── src/
│       ├── index.ts                HTTP server with /health and the WebSocket server
│       ├── types.ts                Shared types and the WebSocket protocol
│       ├── handlers/
│       │   └── MessageHandler.ts   Message routing, timers, bots, disconnect and rejoin
│       ├── room/
│       │   └── RoomManager.ts      Rooms, room codes, sockets, broadcasting
│       └── game/
│           ├── GameState.ts        GameEngine: the rules engine
│           ├── StateMachine.ts     Allowed phase transitions
│           ├── Card.ts             Card comparison, follow-suit check, Vakkai eligibility
│           ├── Deck.ts             Deck, shuffle, deal, toss scoring
│           ├── TrickLogic.ts       Trick winner and turn order
│           ├── Scoring.ts          Points, match end, who deals next
│           └── BotStrategy.ts      Computer player decisions
└── render.yaml                     Render service definition
```

---

## Getting started

### Requirements

- Node.js **20.19+** or **22.12+** (Vite 7's minimum)
- npm

### Run locally

Start the server and the client in two terminals.

```bash
# Terminal 1: game server on http://localhost:3001 (WebSocket on the same port)
cd server
npm install
npm run dev
```

```bash
# Terminal 2: client on http://localhost:5173
cd client
npm install
npm run dev
```

Open http://localhost:5173. To play alone, create a room and fill the other three seats with bots. To test with several people, open the app in more browser windows (or on phones on the same network with `npm run dev -- --host`) and join with the room code.

### Different ports

```bash
cd server && PORT=3101 npm run dev
cd client && VITE_WS_URL=ws://localhost:3101 npx vite --port 5199
```

### Production build

```bash
cd server && npm run build && npm start   # compiles to server/dist and runs it
cd client && npm run build                # outputs static files to client/dist
```

---

## Configuration

| Variable | Used by | Default | Meaning |
|---|---|---|---|
| `PORT` | server | `3001` | Port for HTTP and WebSocket (Render sets this) |
| `NODE_ENV` | server | | Set to `production` on Render |
| `VITE_WS_URL` | client, at build time | `ws://localhost:3001` | WebSocket URL of the game server. Use `wss://` in production |

---

## Checks

There are no automated tests yet. Before opening a pull request, run the type checks, the linter and a build:

```bash
cd client && npx tsc -b && npx eslint src && npx vite build
cd server && npx tsc --noEmit -p .
```

`eslint` currently reports one known error in `client/src/hooks/useWebSocket.ts` (react-hooks/refs, "Cannot access refs during render").

---

## Deployment

| Part | Host | How it deploys |
|---|---|---|
| Server | Render web service `hukum-server`, defined in `render.yaml` | Builds with `npm install && npm run build` in `server/` and starts with `npm start`. Health check: `/health`. Auto-deploys on every push to the `Deployment` branch |
| Client | Vercel project rooted at `client/` | `VITE_WS_URL` is set in the Vercel project to the Render server's `wss://` address. A push to `main` builds Production; a push to `Deployment` builds a Preview, which is promoted with `npx vercel promote <preview-url> --yes` from `client/` |

Redeploying the server ends every game in progress, because rooms are held in memory.

---

## WebSocket protocol

All messages are JSON objects with a `type` field. The full definitions are in `server/src/types.ts`.

**Client to server**

| Message | Purpose |
|---|---|
| `CREATE_ROOM`, `JOIN_ROOM` | Create or join a room with a nickname and team. `JOIN_ROOM` can also reclaim your seat after a refresh |
| `TOGGLE_SWITCH_REQUEST`, `ADD_BOT`, `REMOVE_BOT`, `READY` | Waiting-room actions |
| `TOSS_PICK` | Pick a card in the opening toss |
| `PASS_VAKKAI`, `DECLARE_VAKKAI` | Vakkai decision |
| `CHOOSE_HUKUM` | Choose the trump suit |
| `PLAY_CARD` | Play a card from your hand |
| `SEND_MESSAGE` | Room chat |
| `NEW_GAME`, `GO_HOME`, `LEAVE_ROOM` | Rematch, return home, leave the room |

**Server to client**

| Message | Purpose |
|---|---|
| `ROOM_CREATED`, `ROOM_JOINED` | Your room code, player ID and seat |
| `GAME_STATE` | The full public game state, sent after every change |
| `PRIVATE_CARDS` | Your own hand, sent only to you |
| `PLAYER_JOINED`, `PLAYER_LEFT`, `PLAYER_READY`, `SWITCH_REQUEST_UPDATED`, `TEAMS_SWAPPED` | Room events |
| `VAKKAI_DECLARED`, `VAKKAI_PASSED`, `HUKUM_CHOSEN`, `CARD_PLAYED`, `TRICK_WINNER`, `HAND_END`, `MATCH_END` | Game events |
| `CHAT_MESSAGE` | Chat |
| `ERROR` | A rejected action, with a message |

---

## Current limitations

- No accounts or database yet: players are anonymous, and nickname and settings are stored in the browser only.
- Rooms are lost when the server restarts or redeploys.
- The free Render plan sleeps when idle, so the first connection can be slow.
- Chat length is limited in the interface only; the server does not yet validate message length or rate.
- No automated tests.

---

## Roadmap

Hukum is being built into a full mobile-first game platform. The planned milestones, none of which are live yet:

1. Platform foundations: database, guest sign-in, API contracts, design system
2. Core game experience: onboarding, Quick Play matchmaking, friends' rooms, redesigned table and results
3. Player identity and profiles
4. In-game currencies
5. Store and purchases (cosmetic only; nothing that affects play)
6. Inventory and progression
7. Social: friends, clubs, spectating
8. Events, leaderboards, mail, notifications and gift codes
9. Production readiness

The game rules stay as described above, and the server will stay the only authority over game state and anything of value.

---

## Credits

- Fonts: [Fredoka](https://fonts.google.com/specimen/Fredoka) and [Lilita One](https://fonts.google.com/specimen/Lilita+One), SIL Open Font License; licence files are in `client/src/assets/fonts/`.
- Music and sound effects: CC0 (public domain) assets.
- All card art and graphics are original.
