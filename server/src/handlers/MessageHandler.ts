// ============================================
// HUKUM GAME - MESSAGE HANDLER
// ============================================

import { WebSocket } from 'ws';
import { v4 as uuidv4 } from 'uuid';
import { ClientMessage, ServerMessage, PlayerId, Suit, TeamId, SUITS } from '../types.js';
import { RoomManager, getRoomManager } from '../room/RoomManager.js';
import { isTrickComplete } from '../game/TrickLogic.js';
import { shouldDeclareVakkai, chooseTrumpSuit, chooseCard } from '../game/BotStrategy.js';
import { isVakkaiEligible } from '../game/Card.js';

type RoomEntry = NonNullable<ReturnType<RoomManager['getRoom']>>;

// Store player-to-room mapping
const playerRooms = new Map<PlayerId, string>();
const socketToPlayer = new Map<WebSocket, PlayerId>();

// One pending automated action (bot / disconnected player) per room
const autoTurnTimers = new Map<string, NodeJS.Timeout>();

// Delays so humans can follow what bots do
const BOT_DECISION_DELAY_MS = 800;
const BOT_PLAY_DELAY_MS = 1000;
const DISCONNECTED_PLAY_DELAY_MS = 2000;
/**
 * After Hukum is chosen, clients animate the second deal and then fly the suit
 * into the Hukum medal. Automated players hold their first card until then;
 * humans can still play at any time. Measured client timings:
 * - second deal on its own: ~3 s after Hukum is chosen
 * - when Hukum is chosen while the first deal is still animating, the two deals
 *   run back to back and end ~6.8 s after the first deal started
 * - Hukum flight: ~1.3 s (+ a small margin)
 */
const SECOND_DEAL_MS = 3000;
const BOTH_DEALS_MS = 6800;
const HUKUM_FLIGHT_MS = 1600;

// Per room: time (ms since epoch) before which automated players don't play
const autoPlayNotBefore = new Map<string, number>();

// Opening toss pacing
const TOSS_BOT_PICK_MIN_MS = 900;
const TOSS_BOT_PICK_MAX_MS = 2600;
const TOSS_DISCONNECTED_PICK_MS = 1200;
/** Cards face up + team totals + "Team X deals!" before the deal starts */
const TOSS_RESULT_MS = 3600;
/** Cards face up + "Tie!" before the new spread */
const TOSS_TIE_MS = 3000;

// Pending toss timers per room (bot picks, deadline, reveal pause)
const tossTimers = new Map<string, NodeJS.Timeout[]>();

/**
 * Handle incoming WebSocket messages
 */
export function handleMessage(socket: WebSocket, data: string): void {
    const roomManager = getRoomManager();

    try {
        const message = JSON.parse(data) as ClientMessage;

        switch (message.type) {
            case 'CREATE_ROOM':
                handleCreateRoom(socket, message.playerName, message.team, roomManager);
                break;

            case 'JOIN_ROOM':
                handleJoinRoom(socket, message.roomCode, message.playerName, message.team, roomManager, message.rejoinId);
                break;

            case 'LEAVE_ROOM':
                handleLeaveRoom(socket);
                break;

            case 'TOGGLE_SWITCH_REQUEST':
                handleToggleSwitchRequest(socket, roomManager);
                break;

            case 'ADD_BOT':
                handleAddBot(socket, message.team, roomManager);
                break;

            case 'REMOVE_BOT':
                handleRemoveBot(socket, message.botId, roomManager);
                break;

            case 'READY':
                handleReady(socket, roomManager);
                break;

            case 'PASS_VAKKAI':
                handlePassVakkai(socket, roomManager);
                break;

            case 'DECLARE_VAKKAI':
                handleDeclareVakkai(socket, roomManager);
                break;

            case 'CHOOSE_HUKUM':
                handleChooseHukum(socket, message.suit, roomManager);
                break;

            case 'PLAY_CARD':
                handlePlayCard(socket, message.cardId, roomManager);
                break;

            case 'SELECT_DEALER':
                handleSelectDealer(socket, message.dealerId, roomManager);
                break;

            case 'TOSS_PICK':
                handleTossPick(socket, message.slot, roomManager);
                break;

            case 'SEND_MESSAGE':
                handleChatMessage(socket, message.text, roomManager);
                break;

            case 'NEW_GAME':
                handleNewGame(socket, roomManager);
                break;

            case 'GO_HOME':
                handleGoHome(socket, roomManager);
                break;

            default:
                sendError(socket, 'Unknown message type');
        }
    } catch (e) {
        sendError(socket, 'Invalid message format');
    }
}

/**
 * Handle player disconnect
 */
export function handleDisconnect(socket: WebSocket): void {
    detachPlayer(socket, false);
}

/**
 * Take the socket's player out of their room (socket closed, or LEAVE_ROOM).
 * - Lobby phases: the player is removed and the seat freed.
 * - During a game: the seat stays, marked disconnected. Cards are played for them;
 *   a Vakkai / Hukum decision waits for them (the game pauses) until they rejoin.
 * `keepSocket`: the socket stays open (LEAVE_ROOM), so stop sending this room's messages to it.
 */
function detachPlayer(socket: WebSocket, keepSocket: boolean): void {
    const playerId = socketToPlayer.get(socket);
    if (!playerId) return;
    socketToPlayer.delete(socket);

    const roomCode = playerRooms.get(playerId);
    if (!roomCode) return;

    const roomManager = getRoomManager();
    const room = roomManager.getRoom(roomCode);
    if (!room) return;

    const player = room.engine.getPlayer(playerId);
    const playerName = player?.name ?? 'A player';
    const phase = room.engine.getPhase();
    const isLobby = phase === 'WAITING_FOR_PLAYERS' || phase === 'READY_CHECK';

    if (isLobby) {
        // LOBBY: fully remove player, free the seat
        roomManager.broadcast(roomCode, { type: 'PLAYER_LEFT', playerId, playerName }, playerId);
        roomManager.removePlayer(roomCode, playerId);
        playerRooms.delete(playerId);

        // If room still exists, reset phase to WAITING_FOR_PLAYERS and broadcast
        const updatedRoom = roomManager.getRoom(roomCode);
        if (updatedRoom) {
            updatedRoom.engine.forceReset();
            broadcastGameState(roomCode, roomManager);
        }
        console.log(`[LOBBY] Player ${playerId.slice(0, 8)} ${keepSocket ? 'left' : 'removed from'} room ${roomCode}`);
        return;
    }

    // GAMEPLAY: mark disconnected, keep the seat
    if (player) {
        player.isConnected = false;
        console.log(`[GAME] Player ${player.name} ${keepSocket ? 'left' : 'disconnected'} mid-game in room ${roomCode}`);
    }
    if (keepSocket) roomManager.detachSocket(roomCode, playerId);

    roomManager.broadcast(roomCode, { type: 'PLAYER_LEFT', playerId, playerName }, playerId);
    broadcastGameState(roomCode, roomManager);

    // If it's this player's card to play, auto-play after a delay
    scheduleAutoTurn(roomCode, roomManager);
    // During the toss the server picks for them
    if (phase === 'INITIAL_TOSS') scheduleToss(roomCode, roomManager);
}

function handleLeaveRoom(socket: WebSocket): void {
    detachPlayer(socket, true);
}

/**
 * Schedule the next automated action if the current turn belongs to a bot
 * (any decision phase) or a disconnected human (card play only, random card).
 * Call after every state change. Replaces any previously pending action for the room.
 */
function scheduleAutoTurn(roomCode: string, roomManager: RoomManager): void {
    const pending = autoTurnTimers.get(roomCode);
    if (pending) {
        clearTimeout(pending);
        autoTurnTimers.delete(roomCode);
    }

    const room = roomManager.getRoom(roomCode);
    if (!room) {
        autoPlayNotBefore.delete(roomCode);
        return;
    }

    // Don't let bots play on in an abandoned room; resumes when someone rejoins
    if (!room.engine.hasConnectedHumans()) return;

    const gs = room.engine.getGameState();
    const turnId = gs.currentTurnId;
    if (!turnId) return;

    const player = room.engine.getPlayer(turnId);
    if (!player) return;

    const phase = gs.phase;
    const isPlayPhase = phase === 'TRICK_PLAY' || phase === 'VAKKAI_PLAY';

    // Full trick waiting for resolution — resolveTrickAndContinue will reschedule
    if (isPlayPhase && isTrickComplete(gs.currentTrick, gs.vakkai.active)) return;

    let delay: number;
    if (player.isBot) {
        if (phase === 'VAKKAI_DECISION' || phase === 'HUKUM_SELECTION') delay = BOT_DECISION_DELAY_MS;
        else if (isPlayPhase) delay = BOT_PLAY_DELAY_MS;
        else return;
    } else if (!player.isConnected && isPlayPhase) {
        delay = DISCONNECTED_PLAY_DELAY_MS;
    } else {
        return;
    }

    // Let the Hukum reveal finish before the first automated card
    if (isPlayPhase) {
        const notBefore = autoPlayNotBefore.get(roomCode);
        if (notBefore !== undefined) {
            const wait = notBefore - Date.now();
            if (wait > delay) delay = wait;
            else if (wait <= 0) autoPlayNotBefore.delete(roomCode);
        }
    }

    const timer = setTimeout(() => {
        autoTurnTimers.delete(roomCode);
        runAutoTurn(roomCode, turnId, phase, roomManager);
    }, delay);
    autoTurnTimers.set(roomCode, timer);
}

/**
 * Execute the automated action scheduled by scheduleAutoTurn.
 */
function runAutoTurn(roomCode: string, turnId: PlayerId, expectedPhase: string, roomManager: RoomManager): void {
    const room = roomManager.getRoom(roomCode);
    if (!room) return;

    const gs = room.engine.getGameState();
    if (gs.currentTurnId !== turnId || gs.phase !== expectedPhase) return; // State moved on

    const player = room.engine.getPlayer(turnId);
    if (!player) return;
    if (!player.isBot && player.isConnected) return; // Human reconnected

    switch (gs.phase) {
        case 'VAKKAI_DECISION':
            if (shouldDeclareVakkai(player.hand)) {
                console.log(`[BOT] ${player.name} declares Vakkai`);
                applyDeclareVakkai(roomCode, room, turnId, roomManager);
            } else {
                applyPassVakkai(roomCode, room, turnId, roomManager);
            }
            return;

        case 'HUKUM_SELECTION': {
            const suit = chooseTrumpSuit(player.hand);
            console.log(`[BOT] ${player.name} chooses ${suit} as Hukum`);
            applyChooseHukum(roomCode, room, turnId, suit, roomManager);
            return;
        }

        case 'TRICK_PLAY':
        case 'VAKKAI_PLAY': {
            const validCards = room.engine.getValidCards(turnId);
            if (validCards.length === 0) return;

            const card = player.isBot
                ? chooseCard({
                    validCards,
                    trick: gs.currentTrick,
                    trumpSuit: gs.trumpSuit,
                    myTeam: player.team,
                    teamOf: id => room.engine.getPlayer(id)?.team,
                })
                : validCards[Math.floor(Math.random() * validCards.length)];

            const label = player.isBot ? 'BOT' : 'AUTO';
            console.log(`[${label}] ${player.name} plays ${card.rank} of ${card.suit}`);
            applyPlayCard(roomCode, room, turnId, card.id, roomManager);
            return;
        }
    }
}

/**
 * Resolve a completed trick, handle hand/match end, and continue game flow.
 * Shared by human, bot and disconnected-player card plays.
 */
function resolveTrickAndContinue(roomCode: string, roomManager: RoomManager): void {
    const room = roomManager.getRoom(roomCode);
    if (!room) return;

    const trickResult = room.engine.resolveTrick();
    const gameState = room.engine.getGameState();

    if (gameState.phase === 'HAND_END' && trickResult.handEnd) {
        roomManager.broadcast(roomCode, {
            type: 'HAND_END',
            winnerTeam: trickResult.handEnd.team,
            points: trickResult.handEnd.points,
            reason: trickResult.handEnd.reason,
        });

        broadcastGameState(roomCode, roomManager);

        // Wait 2s before auto-selecting dealer and starting next hand
        setTimeout(() => {
            const r = roomManager.getRoom(roomCode);
            if (r && r.engine.getPhase() === 'HAND_END') {
                console.log(`[DEALER] Auto-selecting dealer for next hand in room ${roomCode}`);
                r.engine.transitionToDealerSelection();
                if (r.engine.autoSelectDealer()) {
                    console.log('[DEALER] Dealer auto-selected, starting next hand');
                    sendPrivateCards(roomCode, roomManager);
                    broadcastGameState(roomCode, roomManager);
                    // Chain: check if next player is disconnected
                    scheduleAutoTurn(roomCode, roomManager);
                } else {
                    console.error(`[ERROR] Failed to auto-select dealer in room ${roomCode}`);
                }
            }
        }, 2000);
    } else if (gameState.phase === 'MATCH_END') {
        const winnerTeam = gameState.score.A >= 16 ? 'A' as const : 'B' as const;
        roomManager.broadcast(roomCode, {
            type: 'MATCH_END',
            winnerTeam,
            finalScore: gameState.score,
        });
        broadcastGameState(roomCode, roomManager);
    } else {
        broadcastGameState(roomCode, roomManager);
        // Chain: check if next player is disconnected
        scheduleAutoTurn(roomCode, roomManager);
    }
}

// ============================================
// MESSAGE HANDLERS
// ============================================

function handleCreateRoom(socket: WebSocket, playerName: string, team: TeamId, roomManager: RoomManager): void {
    // Already in a room on this socket (e.g. after Home): leave it first so its messages stop
    if (socketToPlayer.has(socket)) detachPlayer(socket, true);

    const result = roomManager.createRoom(playerName, team, socket);

    if (!result) {
        sendError(socket, 'Failed to create room');
        return;
    }

    const { roomCode, playerId, player } = result;

    playerRooms.set(playerId, roomCode);
    socketToPlayer.set(socket, playerId);

    send(socket, {
        type: 'ROOM_CREATED',
        roomCode,
        playerId,
        seat: player.seat,
    });

    // Send current game state to creator
    const room = roomManager.getRoom(roomCode);
    if (room) {
        send(socket, {
            type: 'GAME_STATE',
            state: room.engine.getPublicState(),
        });
    }
}

const TEAM_NAMES: Record<TeamId, string> = { A: 'Alpha', B: 'Bravo' };

function handleJoinRoom(socket: WebSocket, rawCode: string, playerName: string, team: TeamId, roomManager: RoomManager, rejoinId?: PlayerId): void {
    const roomCode = String(rawCode ?? '').trim().toUpperCase();
    const room = roomManager.getRoom(roomCode);
    if (!room) {
        sendError(socket, 'Room not found');
        return;
    }

    // Already in a room on this socket (e.g. after Home): leave it first so its messages stop
    if (socketToPlayer.has(socket)) detachPlayer(socket, true);

    const phase = room.engine.getPhase();
    const isGameplay = phase !== 'WAITING_FOR_PLAYERS' && phase !== 'READY_CHECK';

    // Check for rejoin: is there a disconnected player on this team?
    if (isGameplay) {
        // Prefer the player's own previous seat; otherwise any disconnected seat on the team
        const previous = rejoinId ? room.engine.getPlayer(rejoinId) : undefined;
        const disconnectedPlayer = previous && !previous.isBot && !previous.isConnected
            ? previous
            : room.engine.getDisconnectedPlayerOnTeam(team);
        if (disconnectedPlayer) {
            // REJOIN: take over the disconnected player's seat
            const oldId = disconnectedPlayer.id;
            const newId = uuidv4();

            const reconnected = room.engine.reconnectPlayer(oldId, newId, playerName);
            if (reconnected) {
                roomManager.rejoinPlayer(roomCode, oldId, newId, socket);

                playerRooms.set(newId, roomCode);
                socketToPlayer.set(socket, newId);

                // Clean up old mapping
                playerRooms.delete(oldId);

                send(socket, {
                    type: 'ROOM_JOINED',
                    roomCode,
                    playerId: newId,
                    seat: reconnected.seat,
                });

                // Send their hand back
                roomManager.sendToPlayer(roomCode, newId, {
                    type: 'PRIVATE_CARDS',
                    cards: reconnected.hand,
                });

                broadcastGameState(roomCode, roomManager);
                // Resume bots if they were paused because no humans were connected
                scheduleAutoTurn(roomCode, roomManager);
                console.log(`[REJOIN] Player ${playerName} rejoined room ${roomCode} at seat ${reconnected.seat}`);
                return;
            }
        } else {
            const other: TeamId = team === 'A' ? 'B' : 'A';
            sendError(socket, room.engine.getDisconnectedPlayerOnTeam(other)
                ? `This game has already started. A seat is free on Team ${TEAM_NAMES[other]}.`
                : 'This game has already started');
            return;
        }
    }

    // Normal join (lobby phase)
    const players = room.engine.getAllPlayers();
    if (players.length >= 4) {
        sendError(socket, 'Room is full');
        return;
    }
    if (players.filter(p => p.team === team).length >= 2) {
        const other: TeamId = team === 'A' ? 'B' : 'A';
        sendError(socket, `Team ${TEAM_NAMES[team]} is full. Pick Team ${TEAM_NAMES[other]}.`);
        return;
    }

    const result = roomManager.joinRoom(roomCode, playerName, team, socket);

    if (!result) {
        sendError(socket, 'Room is full');
        return;
    }

    const { playerId, player } = result;

    playerRooms.set(playerId, roomCode);
    socketToPlayer.set(socket, playerId);

    // Send join confirmation to new player
    send(socket, {
        type: 'ROOM_JOINED',
        roomCode,
        playerId,
        seat: player.seat,
    });

    // Notify others
    roomManager.broadcast(roomCode, {
        type: 'PLAYER_JOINED',
        player: {
            id: player.id,
            name: player.name,
            seat: player.seat,
            team: player.team,
            isReady: player.isReady,
            isConnected: player.isConnected,
            wantsSwitch: player.wantsSwitch,
            isBot: player.isBot,
        },
    }, playerId);

    // Check if room is now full (4 players) - start ready check
    if (room.engine.getAllPlayers().length === 4) {
        room.engine.startReadyCheck();
    }

    // Send current game state
    broadcastGameState(roomCode, roomManager);
}

function handleToggleSwitchRequest(socket: WebSocket, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) {
        console.log('[ERROR] Toggle switch failed: room not found');
        return;
    }

    console.log(`[SWITCH] Player ${playerId.slice(0, 8)} toggling switch request`);

    if (!room.engine.toggleSwitchRequest(playerId)) {
        sendError(socket, 'Cannot toggle switch request now');
        return;
    }

    const player = room.engine.getPlayer(playerId);
    if (!player) return;

    // Notify all players about the switch request update
    roomManager.broadcast(roomCode, {
        type: 'SWITCH_REQUEST_UPDATED',
        playerId,
        wantsSwitch: player.wantsSwitch,
    });

    // Check if a swap occurred
    const swapResult = room.engine.getSwapResult(playerId);
    if (swapResult.swapped && swapResult.partnerId) {
        console.log(`[SWAP] Players ${playerId.slice(0, 8)} and ${swapResult.partnerId.slice(0, 8)} swapped teams`);

        // Notify all players about the swap
        roomManager.broadcast(roomCode, {
            type: 'TEAMS_SWAPPED',
            player1Id: playerId,
            player2Id: swapResult.partnerId,
        });
    }

    broadcastGameState(roomCode, roomManager);
}

function handleChangeTeam(socket: WebSocket, team: TeamId, roomManager: RoomManager): void {
    // This function is deprecated - kept for compatibility but does nothing
    sendError(socket, 'Team changing is no longer supported. Use switch team feature instead.');
}

function handleReady(socket: WebSocket, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) {
        console.log('[ERROR] Ready failed: room not found');
        return;
    }

    console.log(`[READY] Player ${playerId.slice(0, 8)} is ready`);
    room.engine.setPlayerReady(playerId, true);

    // Notify all
    roomManager.broadcast(roomCode, {
        type: 'PLAYER_READY',
        playerId,
    });

    // Broadcast updated game state so UI reflects ready status
    broadcastGameState(roomCode, roomManager);

    startGameIfAllReady(roomCode, room, roomManager);
}

/**
 * Start the match with the opening toss once 4 players are seated and ready.
 */
function startGameIfAllReady(roomCode: string, room: RoomEntry, roomManager: RoomManager): void {
    if (!room.engine.allPlayersReady()) return;

    console.log('[GAME] All players ready - starting toss');
    room.engine.startToss();
    broadcastGameState(roomCode, roomManager);
    scheduleToss(roomCode, roomManager);
}

// ============================================
// OPENING TOSS
// ============================================

function clearTossTimers(roomCode: string): void {
    for (const t of tossTimers.get(roomCode) ?? []) clearTimeout(t);
    tossTimers.delete(roomCode);
}

function addTossTimer(roomCode: string, ms: number, fn: () => void): void {
    const list = tossTimers.get(roomCode) ?? [];
    list.push(setTimeout(fn, ms));
    tossTimers.set(roomCode, list);
}

/**
 * (Re)schedule automated picks for the current toss round:
 * bots after a short random delay, disconnected humans quickly, everyone else at the deadline.
 * Every timer re-checks the round, so stale timers do nothing.
 */
function scheduleToss(roomCode: string, roomManager: RoomManager): void {
    clearTossTimers(roomCode);
    const room = roomManager.getRoom(roomCode);
    const toss = room?.engine.getGameState().toss;
    if (!room || !toss || toss.result) return;
    const round = toss.round;

    const pickFor = (id: PlayerId) => {
        const r = roomManager.getRoom(roomCode);
        if (r?.engine.getGameState().toss?.round !== round) return;
        if (r.engine.autoPickTossCard(id)) afterTossPick(roomCode, roomManager);
    };

    for (const id of room.engine.getTossPending()) {
        const p = room.engine.getPlayer(id);
        if (!p) continue;
        if (p.isBot) {
            addTossTimer(roomCode, TOSS_BOT_PICK_MIN_MS + Math.random() * (TOSS_BOT_PICK_MAX_MS - TOSS_BOT_PICK_MIN_MS), () => pickFor(id));
        } else if (!p.isConnected) {
            addTossTimer(roomCode, TOSS_DISCONNECTED_PICK_MS, () => pickFor(id));
        }
    }

    // Out of time: random card for anyone who hasn't picked
    addTossTimer(roomCode, Math.max(0, toss.deadline - Date.now()), () => {
        const r = roomManager.getRoom(roomCode);
        if (r?.engine.getGameState().toss?.round !== round) return;
        let changed = false;
        for (const id of r.engine.getTossPending()) changed = r.engine.autoPickTossCard(id) || changed;
        if (changed) afterTossPick(roomCode, roomManager);
    });
}

/** After any pick: broadcast; once all four have picked, reveal, then deal or redraw. */
function afterTossPick(roomCode: string, roomManager: RoomManager): void {
    const room = roomManager.getRoom(roomCode);
    if (!room) return;
    broadcastGameState(roomCode, roomManager);

    const toss = room.engine.getGameState().toss;
    if (!toss?.result) return;

    clearTossTimers(roomCode);
    const round = toss.round;
    console.log(`[TOSS] Round ${round}: A=${toss.totals!.A} B=${toss.totals!.B} -> ${toss.result === 'TIE' ? 'tie, draw again' : `Team ${toss.result} deals`}`);

    addTossTimer(roomCode, toss.result === 'TIE' ? TOSS_TIE_MS : TOSS_RESULT_MS, () => {
        const r = roomManager.getRoom(roomCode);
        const t = r?.engine.getGameState().toss;
        if (!r || t?.round !== round) return;
        tossTimers.delete(roomCode);

        if (t.result === 'TIE') {
            r.engine.redoToss();
            broadcastGameState(roomCode, roomManager);
            scheduleToss(roomCode, roomManager);
            return;
        }

        r.engine.finishToss();
        broadcastGameState(roomCode, roomManager);
        sendPrivateCards(roomCode, roomManager);
        // First Vakkai decision may belong to a bot
        scheduleAutoTurn(roomCode, roomManager);
    });
}

function handleTossPick(socket: WebSocket, slot: number, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;
    if (!room.engine.pickTossCard(playerId, slot)) {
        // Slot taken a moment ago, or already picked: resend state so the client catches up
        broadcastGameState(roomCode, roomManager);
        return;
    }
    afterTossPick(roomCode, roomManager);
}

function handleAddBot(socket: WebSocket, team: TeamId, roomManager: RoomManager): void {
    const { roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    const phase = room.engine.getPhase();
    if (phase !== 'WAITING_FOR_PLAYERS' && phase !== 'READY_CHECK') {
        sendError(socket, 'Bots can only be added before the game starts');
        return;
    }

    if (team !== 'A' && team !== 'B') {
        sendError(socket, 'Invalid team');
        return;
    }

    const bot = roomManager.addBot(roomCode, team);
    if (!bot) {
        sendError(socket, 'That team is full');
        return;
    }

    console.log(`[BOT] ${bot.name} added to Team ${team} in room ${roomCode}`);

    if (room.engine.getAllPlayers().length === 4 && room.engine.getPhase() === 'WAITING_FOR_PLAYERS') {
        room.engine.startReadyCheck();
    }

    broadcastGameState(roomCode, roomManager);

    // If every human was already ready, the bot completes the table
    startGameIfAllReady(roomCode, room, roomManager);
}

function handleRemoveBot(socket: WebSocket, botId: PlayerId, roomManager: RoomManager): void {
    const { roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    const phase = room.engine.getPhase();
    if (phase !== 'WAITING_FOR_PLAYERS' && phase !== 'READY_CHECK') {
        sendError(socket, 'Bots can only be removed before the game starts');
        return;
    }

    const bot = room.engine.getPlayer(botId);
    if (!bot || !bot.isBot) {
        sendError(socket, 'Not a bot');
        return;
    }

    roomManager.removePlayer(roomCode, botId);
    console.log(`[BOT] ${bot.name} removed from room ${roomCode}`);

    // Same as a human leaving the lobby: back to waiting
    room.engine.forceReset();
    roomManager.broadcast(roomCode, { type: 'PLAYER_LEFT', playerId: botId });
    broadcastGameState(roomCode, roomManager);
}

function handlePassVakkai(socket: WebSocket, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    if (!applyPassVakkai(roomCode, room, playerId, roomManager)) {
        sendError(socket, 'Cannot pass Vakkai now');
    }
}

function handleDeclareVakkai(socket: WebSocket, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    if (!applyDeclareVakkai(roomCode, room, playerId, roomManager)) {
        const eligible = isVakkaiEligible(room.engine.getPlayerHand(playerId));
        sendError(socket, eligible
            ? 'Cannot declare Vakkai now'
            : 'Vakkai needs exactly 3 cards of one suit and 1 card of another');
    }
}

function handleChooseHukum(socket: WebSocket, suit: Suit, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    if (!SUITS.includes(suit) || !applyChooseHukum(roomCode, room, playerId, suit, roomManager)) {
        sendError(socket, 'Cannot choose Hukum now');
    }
}

function handlePlayCard(socket: WebSocket, cardId: string, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    const error = applyPlayCard(roomCode, room, playerId, cardId, roomManager);
    if (error) {
        sendError(socket, error);
    }
}

// ============================================
// SHARED ACTIONS (used by humans and bots)
// ============================================

function applyPassVakkai(roomCode: string, room: RoomEntry, playerId: PlayerId, roomManager: RoomManager): boolean {
    if (!room.engine.passVakkai(playerId)) return false;

    roomManager.broadcast(roomCode, {
        type: 'VAKKAI_PASSED',
        playerId,
    });

    broadcastGameState(roomCode, roomManager);
    scheduleAutoTurn(roomCode, roomManager);
    return true;
}

function applyDeclareVakkai(roomCode: string, room: RoomEntry, playerId: PlayerId, roomManager: RoomManager): boolean {
    if (!room.engine.declareVakkai(playerId)) return false;

    roomManager.broadcast(roomCode, {
        type: 'VAKKAI_DECLARED',
        playerId,
    });

    // Send remaining cards
    sendPrivateCards(roomCode, roomManager);
    broadcastGameState(roomCode, roomManager);
    scheduleAutoTurn(roomCode, roomManager);
    return true;
}

function applyChooseHukum(roomCode: string, room: RoomEntry, playerId: PlayerId, suit: Suit, roomManager: RoomManager): boolean {
    if (!room.engine.chooseHukum(playerId, suit)) return false;
    const dealsEnd = Math.max(Date.now() + SECOND_DEAL_MS, room.engine.getFirstDealAt() + BOTH_DEALS_MS);
    autoPlayNotBefore.set(roomCode, dealsEnd + HUKUM_FLIGHT_MS);

    roomManager.broadcast(roomCode, {
        type: 'HUKUM_CHOSEN',
        suit,
        chooserId: playerId,
    });

    // Send remaining cards
    sendPrivateCards(roomCode, roomManager);
    broadcastGameState(roomCode, roomManager);
    scheduleAutoTurn(roomCode, roomManager);
    return true;
}

/**
 * Play a card. Returns an error message, or null on success.
 */
function applyPlayCard(roomCode: string, room: RoomEntry, playerId: PlayerId, cardId: string, roomManager: RoomManager): string | null {
    const player = room.engine.getPlayer(playerId);
    const card = player?.hand.find(c => c.id === cardId);

    const result = room.engine.playCard(playerId, cardId);

    if (!result.success || !card) {
        return result.error || 'Cannot play card';
    }

    // Broadcast card played
    roomManager.broadcast(roomCode, {
        type: 'CARD_PLAYED',
        playerId,
        card,
    });

    // Send updated hands to all players (card should vanish from hand)
    sendPrivateCards(roomCode, roomManager);

    if (result.trickComplete) {
        // Broadcast state with ALL cards visible
        broadcastGameState(roomCode, roomManager);

        // Wait 1.5s so players can see all cards, then resolve
        setTimeout(() => {
            resolveTrickAndContinue(roomCode, roomManager);
        }, 1500);
    } else {
        broadcastGameState(roomCode, roomManager);
        scheduleAutoTurn(roomCode, roomManager);
    }

    return null;
}

function handleSelectDealer(socket: WebSocket, dealerId: PlayerId, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    if (!room.engine.selectDealer(dealerId)) {
        sendError(socket, 'Cannot select this dealer');
        return;
    }

    // Send new game state and cards
    sendPrivateCards(roomCode, roomManager);
    broadcastGameState(roomCode, roomManager);
    scheduleAutoTurn(roomCode, roomManager);
}

function handleChatMessage(socket: WebSocket, text: string, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    const player = room.engine.getPlayer(playerId);
    if (!player) return;

    roomManager.broadcast(roomCode, {
        type: 'CHAT_MESSAGE',
        playerId,
        playerName: player.name,
        text,
    });
}

function handleNewGame(socket: WebSocket, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    if (room.engine.getPhase() !== 'MATCH_END') {
        sendError(socket, 'Can only start new game after match ends');
        return;
    }

    console.log(`[GAME] New game requested in room ${roomCode}`);
    clearTossTimers(roomCode);
    room.engine.resetMatch();
    broadcastGameState(roomCode, roomManager);
}

function handleGoHome(socket: WebSocket, roomManager: RoomManager): void {
    const { playerId, roomCode, room } = getPlayerContext(socket, roomManager);
    if (!room) return;

    console.log(`🏠 Go home requested in room ${roomCode}`);

    // Broadcast GO_HOME to all players so they return to lobby
    roomManager.broadcast(roomCode, { type: 'GO_HOME' });
}

// ============================================
// UTILITY FUNCTIONS
// ============================================

function getPlayerContext(socket: WebSocket, roomManager: RoomManager): {
    playerId: PlayerId;
    roomCode: string;
    room: ReturnType<RoomManager['getRoom']> | null;
} {
    const playerId = socketToPlayer.get(socket);
    if (!playerId) {
        sendError(socket, 'Not in a room');
        return { playerId: '', roomCode: '', room: null };
    }

    const roomCode = playerRooms.get(playerId);
    if (!roomCode) {
        sendError(socket, 'Room not found');
        return { playerId, roomCode: '', room: null };
    }

    const room = roomManager.getRoom(roomCode);
    if (!room) {
        sendError(socket, 'Room not found');
        return { playerId, roomCode, room: null };
    }

    return { playerId, roomCode, room };
}

function broadcastGameState(roomCode: string, roomManager: RoomManager): void {
    const room = roomManager.getRoom(roomCode);
    if (!room) return;

    roomManager.broadcast(roomCode, {
        type: 'GAME_STATE',
        state: room.engine.getPublicState(),
    });
}

function sendPrivateCards(roomCode: string, roomManager: RoomManager): void {
    const room = roomManager.getRoom(roomCode);
    if (!room) return;

    for (const player of room.engine.getAllPlayers()) {
        roomManager.sendToPlayer(roomCode, player.id, {
            type: 'PRIVATE_CARDS',
            cards: player.hand,
        });
    }
}

function send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === 1) {
        socket.send(JSON.stringify(message));
    }
}

function sendError(socket: WebSocket, message: string): void {
    send(socket, { type: 'ERROR', message });
}
