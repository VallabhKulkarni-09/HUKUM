// ============================================
// HUKUM GAME - WEBSOCKET HOOK
// ============================================

import { useState, useEffect, useCallback, useRef } from 'react';
import type { ServerMessage, Card, PublicGameState, Suit, PlayerId, TeamId } from '../types';
import { playSound, initSounds } from '../audio/soundManager';
import { loadRoomSession, saveRoomSession, type RoomSession } from '../roomLink';

const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:3001';

export interface ChatMessage {
    playerId: string;
    playerName: string;
    text: string;
    timestamp: Date;
}

export interface HandResult {
    winnerTeam: TeamId;
    points: number;
    reason: string;
}

interface UseWebSocketReturn {
    // Connection state
    isConnected: boolean;
    /** The socket closed after opening (server down / network lost) */
    connectionLost: boolean;
    error: string | null;
    /** Increments on every server ERROR, so callers can end pending states */
    errorSeq: number;

    // Room state
    roomCode: string | null;
    playerId: string | null;
    seat: number | null;

    // Game state
    gameState: PublicGameState | null;
    myCards: Card[];
    chatMessages: ChatMessage[];
    lastHandResult: HandResult | null;

    /** Non-error message to show briefly (e.g. "Asha left the game"); `seq` changes per notice */
    notice: { text: string; seq: number } | null;
    /** The room this tab was last in (survives a refresh) */
    session: RoomSession | null;
    /** A rejoin request is waiting for the server */
    rejoining: boolean;

    // Actions
    createRoom: (playerName: string, team: TeamId) => void;
    /** Joining the room this tab was in also asks for the same seat back */
    joinRoom: (roomCode: string, playerName: string, team: TeamId) => void;
    /** Go back into the session's room (same team, own seat if it's still free) */
    rejoin: (playerName: string) => void;
    /** Leave the room and return to the home screen */
    leaveRoom: () => void;
    toggleSwitchRequest: () => void;
    addBot: (team: TeamId) => void;
    removeBot: (botId: PlayerId) => void;
    setReady: () => void;
    passVakkai: () => void;
    declareVakkai: () => void;
    chooseHukum: (suit: Suit) => void;
    playCard: (cardId: string) => void;
    selectDealer: (dealerId: PlayerId) => void;
    tossPick: (slot: number) => void;
    sendMessage: (text: string) => void;
    newGame: () => void;
    goHome: () => void;
}

// Global WebSocket connection (persists across StrictMode remounts)
let globalWs: WebSocket | null = null;

export function useWebSocket(): UseWebSocketReturn {
    const [isConnected, setIsConnected] = useState(false);
    const [connectionLost, setConnectionLost] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [errorSeq, setErrorSeq] = useState(0);
    const [roomCode, setRoomCode] = useState<string | null>(null);
    const [playerId, setPlayerId] = useState<string | null>(null);
    const [seat, setSeat] = useState<number | null>(null);
    const [gameState, setGameState] = useState<PublicGameState | null>(null);
    const [myCards, setMyCards] = useState<Card[]>([]);
    const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
    const [lastHandResult, setLastHandResult] = useState<HandResult | null>(null);
    const [notice, setNotice] = useState<{ text: string; seq: number } | null>(null);
    const [session, setSessionState] = useState<RoomSession | null>(loadRoomSession);
    const [rejoining, setRejoining] = useState(false);

    const messageHandlerRef = useRef<((message: ServerMessage) => void) | null>(null);
    // Room messages are ignored unless we're in a room (a few can still arrive just after leaving)
    const inRoomRef = useRef(false);
    const playerIdRef = useRef<PlayerId | null>(null);
    const rejoiningRef = useRef(false);
    const sessionRef = useRef(session);

    const setSession = useCallback((s: RoomSession | null) => {
        sessionRef.current = s;
        setSessionState(s);
        saveRoomSession(s);
    }, []);

    const resetRoom = useCallback(() => {
        inRoomRef.current = false;
        playerIdRef.current = null;
        setRoomCode(null);
        setPlayerId(null);
        setSeat(null);
        setGameState(null);
        setMyCards([]);
        setChatMessages([]);
        setLastHandResult(null);
    }, []);

    // Handle incoming messages
    const handleMessage = useCallback((message: ServerMessage) => {
        console.log('📨 Received:', message.type);

        switch (message.type) {
            case 'ROOM_CREATED':
            case 'ROOM_JOINED':
                inRoomRef.current = true;
                playerIdRef.current = message.playerId;
                rejoiningRef.current = false;
                setRejoining(false);
                setRoomCode(message.roomCode);
                setPlayerId(message.playerId);
                setSeat(message.seat);
                setChatMessages([]);
                setSession({ roomCode: message.roomCode, playerId: message.playerId, team: message.seat % 2 === 0 ? 'A' : 'B', left: false });
                break;

            case 'GAME_STATE': {
                if (!inRoomRef.current) break;
                setGameState(message.state);
                // Keep the remembered team current (team switches happen in the waiting room)
                const me = message.state.players.find(p => p.id === playerIdRef.current);
                const s = sessionRef.current;
                if (me && s && s.team !== me.team) setSession({ ...s, team: me.team });
                break;
            }

            case 'PRIVATE_CARDS':
                if (!inRoomRef.current) break;
                setMyCards(message.cards);
                break;

            case 'PLAYER_LEFT':
                if (!inRoomRef.current || message.playerId === playerIdRef.current) break;
                setNotice(n => ({ text: `${message.playerName} left the game`, seq: (n?.seq ?? 0) + 1 }));
                setTimeout(() => setNotice(n => (n && n.text === `${message.playerName} left the game` ? null : n)), 3000);
                break;

            case 'CHAT_MESSAGE':
                if (!inRoomRef.current) break;
                setChatMessages(prev => [...prev, {
                    playerId: message.playerId,
                    playerName: message.playerName,
                    text: message.text,
                    timestamp: new Date(),
                }]);
                break;

            case 'HAND_END':
                if (!inRoomRef.current) break;
                setLastHandResult({
                    winnerTeam: message.winnerTeam,
                    points: message.points,
                    reason: message.reason,
                });
                break;

            case 'ERROR':
                setErrorSeq(n => n + 1);
                setError(message.message);
                setTimeout(() => setError(null), 3000);
                // A failed rejoin means that seat is gone: stop offering "Return to game"
                if (rejoiningRef.current) {
                    rejoiningRef.current = false;
                    setRejoining(false);
                    setSession(null);
                }
                break;

            case 'GO_HOME':
                // Match over and everyone went home: nothing to return to
                if (!inRoomRef.current) break;
                resetRoom();
                setSession(null);
                break;

            default:
                // Other messages - just log them
                break;
        }
    }, [resetRoom, setSession]);

    // Store latest handler in ref
    messageHandlerRef.current = handleMessage;

    // Connect to WebSocket (only once globally)
    useEffect(() => {
        const connect = () => {
            if (globalWs && (globalWs.readyState === WebSocket.OPEN || globalWs.readyState === WebSocket.CONNECTING)) {
                // Already connected or connecting
                if (globalWs.readyState === WebSocket.OPEN) {
                    setIsConnected(true);
                }
                return;
            }

            console.log('🔌 Creating new WebSocket connection...');
            const ws = new WebSocket(WS_URL);
            globalWs = ws;

            ws.onopen = () => {
                console.log('🔗 Connected to Hukum server');
                setIsConnected(true);
                setError(null);
                initSounds();
            };

            ws.onclose = () => {
                console.log('❌ Disconnected from server');
                setIsConnected(false);
                setConnectionLost(true);
                globalWs = null;
            };

            ws.onerror = () => {
                setError('Connection error');
            };

            ws.onmessage = (event) => {
                try {
                    const message = JSON.parse(event.data) as ServerMessage;
                    if (messageHandlerRef.current) {
                        messageHandlerRef.current(message);
                    }
                } catch (e) {
                    console.error('Failed to parse message:', e);
                }
            };
        };

        connect();

        // Don't close on unmount - keep connection alive
        return () => {
            // Only log, don't actually close
            console.log('[WS] Component unmounting (connection kept alive)');
        };
    }, []);

    // Send helper
    const send = useCallback((data: object) => {
        console.log('📤 Sending:', data);
        if (globalWs?.readyState === WebSocket.OPEN) {
            globalWs.send(JSON.stringify(data));
        } else {
            console.warn('WebSocket not ready, state:', globalWs?.readyState);
            setError('Not connected to server');
        }
    }, []);

    // Actions
    const createRoom = useCallback((playerName: string, team: TeamId) => {
        console.log('Creating room for:', playerName, 'Team:', team);
        send({ type: 'CREATE_ROOM', playerName, team });
    }, [send]);

    const joinRoom = useCallback((roomCode: string, playerName: string, team: TeamId) => {
        const s = sessionRef.current;
        const rejoinId = s && s.roomCode === roomCode ? s.playerId : undefined;
        send({ type: 'JOIN_ROOM', roomCode, playerName, team, rejoinId });
    }, [send]);

    const rejoin = useCallback((playerName: string) => {
        const s = sessionRef.current;
        if (!s || globalWs?.readyState !== WebSocket.OPEN) return;
        rejoiningRef.current = true;
        setRejoining(true);
        send({ type: 'JOIN_ROOM', roomCode: s.roomCode, playerName, team: s.team, rejoinId: s.playerId });
    }, [send]);

    const leaveRoom = useCallback(() => {
        send({ type: 'LEAVE_ROOM' });
        const s = sessionRef.current;
        const phase = gameState?.phase;
        const running = phase !== undefined && phase !== 'WAITING_FOR_PLAYERS' && phase !== 'READY_CHECK' && phase !== 'MATCH_END';
        // During a game the seat is kept for us; in the waiting room (or after the match) it's gone
        setSession(running && s ? { ...s, left: true } : null);
        resetRoom();
    }, [send, gameState?.phase, resetRoom, setSession]);

    const toggleSwitchRequest = useCallback(() => {
        send({ type: 'TOGGLE_SWITCH_REQUEST' });
    }, [send]);

    const addBot = useCallback((team: TeamId) => {
        send({ type: 'ADD_BOT', team });
    }, [send]);

    const removeBot = useCallback((botId: PlayerId) => {
        send({ type: 'REMOVE_BOT', botId });
    }, [send]);

    const setReady = useCallback(() => {
        send({ type: 'READY' });
    }, [send]);

    const passVakkai = useCallback(() => {
        send({ type: 'PASS_VAKKAI' });
    }, [send]);

    const declareVakkai = useCallback(() => {
        send({ type: 'DECLARE_VAKKAI' });
    }, [send]);

    const chooseHukum = useCallback((suit: Suit) => {
        send({ type: 'CHOOSE_HUKUM', suit });
    }, [send]);

    const playCard = useCallback((cardId: string) => {
        send({ type: 'PLAY_CARD', cardId });
        playSound('cardPlay');
    }, [send]);

    const selectDealer = useCallback((dealerId: PlayerId) => {
        send({ type: 'SELECT_DEALER', dealerId });
    }, [send]);

    const tossPick = useCallback((slot: number) => {
        send({ type: 'TOSS_PICK', slot });
    }, [send]);

    const sendMessage = useCallback((text: string) => {
        send({ type: 'SEND_MESSAGE', text });
    }, [send]);

    const newGame = useCallback(() => {
        send({ type: 'NEW_GAME' });
    }, [send]);

    const goHome = useCallback(() => {
        send({ type: 'GO_HOME' });
    }, [send]);

    return {
        isConnected,
        connectionLost,
        error,
        errorSeq,
        roomCode,
        playerId,
        seat,
        gameState,
        myCards,
        chatMessages,
        lastHandResult,
        notice,
        session,
        rejoining,
        createRoom,
        joinRoom,
        rejoin,
        leaveRoom,
        toggleSwitchRequest,
        addBot,
        removeBot,
        setReady,
        passVakkai,
        declareVakkai,
        chooseHukum,
        playCard,
        selectDealer,
        tossPick,
        sendMessage,
        newGame,
        goHome,
    };
}
