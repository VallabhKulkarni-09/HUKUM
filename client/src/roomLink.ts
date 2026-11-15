// ============================================
// HUKUM - ROOM LINKS AND TAB SESSION
// Invite links are https://<site>/<ROOMCODE>. The room this tab is in is kept in
// sessionStorage (per tab, survives a refresh) so the player can get their seat back.
// ============================================

import type { PlayerId, TeamId } from './types';

const ROOM_PATH = /^\/([A-Za-z]{6})\/?$/;
const SESSION_KEY = 'hukum.room';

/** Room code from a path like "/abcdef" (any case), or null */
export function roomCodeFromPath(pathname: string): string | null {
    const m = ROOM_PATH.exec(pathname);
    return m ? m[1].toUpperCase() : null;
}

export function inviteLink(roomCode: string): string {
    return `${window.location.origin}/${roomCode}`;
}

export interface RoomSession {
    roomCode: string;
    playerId: PlayerId;
    team: TeamId;
    /** Left a running game with Back / Exit to lobby; the home screen offers "Return to game" */
    left: boolean;
}

export function loadRoomSession(): RoomSession | null {
    try {
        const raw = sessionStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        const s = JSON.parse(raw) as Partial<RoomSession>;
        if (typeof s.roomCode !== 'string' || typeof s.playerId !== 'string' || (s.team !== 'A' && s.team !== 'B')) return null;
        return { roomCode: s.roomCode, playerId: s.playerId, team: s.team, left: Boolean(s.left) };
    } catch {
        return null;
    }
}

export function saveRoomSession(s: RoomSession | null): void {
    try {
        if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
        else sessionStorage.removeItem(SESSION_KEY);
    } catch {
        // storage blocked (private mode): the session lasts only while the page is open
    }
}
