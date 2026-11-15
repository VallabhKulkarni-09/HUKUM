// ============================================
// HUKUM GAME - MAIN APP COMPONENT
// ============================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { useWebSocket } from './hooks/useWebSocket';
import { Lobby } from './components/Lobby';
import { GameTable } from './components/GameTable';
import { ChatBox } from './components/ChatBox';
import { RulesPanel } from './components/RulesPanel';
import { SettingsModal } from './components/shared/SettingsModal';
import { Modal } from './components/ui/Modal';
import { AlertIcon, BackIcon, WifiOffIcon } from './components/ui/Icons';
import { playSound, soundManager } from './audio/soundManager';
import { setHapticsEnabled } from './audio/haptics';
import { loadAudioPrefs, loadName, saveAudioPrefs, saveName, type AudioPrefs } from './prefs';
import { loadRoomSession, roomCodeFromPath } from './roomLink';
import './App.css';

// Apply saved audio settings before anything plays, and start decoding sounds
const initialAudio = loadAudioPrefs();
soundManager.configure(initialAudio);
setHapticsEnabled(initialAudio.vibration);
soundManager.init();

// Opened at /<ROOMCODE>: an invite link, or a refresh of this tab's own room.
// The address bar goes back to "/" until we're actually in the room.
const linkCode = roomCodeFromPath(window.location.pathname);
if (window.location.pathname !== '/') window.history.replaceState(null, '', '/');
/** This tab was in that room (refresh / reopened tab): go straight back to the seat */
const resumeOnLoad = linkCode !== null && loadRoomSession()?.roomCode === linkCode;

type RoomHistoryState = { hukumRoom?: string } | null;
const historyRoom = () => (window.history.state as RoomHistoryState)?.hukumRoom;

/** Button press feedback for every button except cards (cards have their own sounds) */
function useTapSounds() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.('button');
      if (!el || el.disabled || el.classList.contains('pcard')) return;
      playSound(el.getAttribute('role') === 'switch' ? 'toggle' : 'buttonClick');
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
}

function App() {
  const {
    isConnected,
    connectionLost,
    error,
    errorSeq,
    roomCode,
    playerId,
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
    tossPick,
    sendMessage,
    newGame,
    goHome,
  } = useWebSocket();

  const [playerName, setPlayerName] = useState(loadName);
  const [audio, setAudio] = useState<AudioPrefs>(initialAudio);
  const [chatOpen, setChatOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [seenMessages, setSeenMessages] = useState(0);
  const [leaveAsk, setLeaveAsk] = useState(false);
  // An invite link opens the Join dialog once; later visits to the home screen start clean
  const [linkJoinCode, setLinkJoinCode] = useState(resumeOnLoad ? null : linkCode);
  if (linkJoinCode && roomCode) setLinkJoinCode(null);

  // Chat starts empty in every room
  const [seenForRoom, setSeenForRoom] = useState(roomCode);
  if (seenForRoom !== roomCode) {
    setSeenForRoom(roomCode);
    setSeenMessages(0);
  }

  // Unread = messages that arrived while the chat popup was closed
  const unreadCount = chatOpen ? 0 : Math.max(0, chatMessages.length - seenMessages);

  const changeName = (name: string) => {
    setPlayerName(name);
    saveName(name);
  };

  const changeAudio = (patch: Partial<AudioPrefs>) => {
    const next = { ...audio, ...patch };
    setAudio(next);
    saveAudioPrefs(next);
    soundManager.configure(next);
    setHapticsEnabled(next.vibration);
    // Let the player hear the new effects level
    if (patch.sfxVolume !== undefined) playSound('cardPlay');
  };

  useTapSounds();

  const openChat = () => setChatOpen(true);
  const closeChat = useCallback(() => {
    setChatOpen(false);
    setSeenMessages(chatMessages.length);
  }, [chatMessages.length]);
  const openRules = () => {
    setSettingsOpen(false);
    setRulesOpen(true);
  };
  const closeRules = useCallback(() => setRulesOpen(false), []);
  const openSettings = () => setSettingsOpen(true);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const inRoom = Boolean(roomCode && gameState && playerId);
  // Home and waiting room have their own How to Play button; the table only has the gear.
  const atTable = inRoom && gameState!.phase !== 'WAITING_FOR_PLAYERS' && gameState!.phase !== 'READY_CHECK';

  // Background music: one track for menus and the waiting room, another at the table
  useEffect(() => {
    soundManager.setMusic(atTable ? 'table' : 'lobby');
  }, [atTable]);

  // Chat ping for other people's messages only
  const chatCount = useRef(chatMessages.length);
  useEffect(() => {
    const fresh = chatMessages.slice(chatCount.current);
    chatCount.current = chatMessages.length;
    if (fresh.some(m => m.playerId !== playerId)) playSound('chat');
  }, [chatMessages, playerId]);

  // Error toast sound
  useEffect(() => {
    if (errorSeq > 0) playSound('error');
  }, [errorSeq]);

  // Refreshed or reopened this tab's room: rejoin as soon as the socket is up
  const autoRejoinDone = useRef(!resumeOnLoad);
  useEffect(() => {
    if (autoRejoinDone.current || !isConnected) return;
    autoRejoinDone.current = true;
    rejoin(playerName);
  }, [isConnected, rejoin, playerName]);

  // Address bar shows /<CODE> while in a room. Leaving (any way) steps back to "/".
  const skipPop = useRef(false);
  useEffect(() => {
    if (roomCode) {
      if (historyRoom() !== roomCode) window.history.pushState({ hukumRoom: roomCode }, '', `/${roomCode}`);
    } else if (historyRoom()) {
      skipPop.current = true;
      window.history.back();
    }
  }, [roomCode]);

  // Browser / phone Back while in a room: stay on the page and ask first
  useEffect(() => {
    const onPop = () => {
      if (skipPop.current) {
        skipPop.current = false;
        return;
      }
      if (roomCode) {
        window.history.pushState({ hukumRoom: roomCode }, '', `/${roomCode}`);
        setLeaveAsk(true);
      } else if (historyRoom()) {
        // Forward into a room we've already left
        window.history.replaceState(null, '', '/');
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [roomCode]);

  const askLeave = () => {
    setSettingsOpen(false);
    setLeaveAsk(true);
  };
  const stay = useCallback(() => setLeaveAsk(false), []);
  const confirmLeave = () => {
    setLeaveAsk(false);
    setChatOpen(false);
    setSettingsOpen(false);
    leaveRoom();
  };

  const phase = gameState?.phase;
  const gameRunning = atTable && phase !== 'MATCH_END';
  const resume = session && (session.left || rejoining) && !inRoom
    ? { roomCode: session.roomCode, pending: rejoining, onResume: () => rejoin(playerName) }
    : null;

  return (
    <>
      {inRoom ? (
        <GameTable
          gameState={gameState!}
          myCards={myCards}
          playerId={playerId!}
          roomCode={roomCode!}
          lastHandResult={lastHandResult}
          unreadCount={unreadCount}
          onPassVakkai={passVakkai}
          onDeclareVakkai={declareVakkai}
          onChooseHukum={chooseHukum}
          onPlayCard={playCard}
          onTossPick={tossPick}
          onReady={setReady}
          onToggleSwitchRequest={toggleSwitchRequest}
          onAddBot={addBot}
          onRemoveBot={removeBot}
          onNewGame={newGame}
          onGoHome={goHome}
          onOpenChat={openChat}
          onOpenRules={openRules}
          onOpenSettings={openSettings}
        />
      ) : (
        <Lobby
          playerName={playerName}
          onChangeName={changeName}
          onCreateRoom={createRoom}
          onJoinRoom={joinRoom}
          onOpenRules={openRules}
          onOpenSettings={openSettings}
          isConnected={isConnected}
          errorSeq={errorSeq}
          initialJoinCode={linkJoinCode}
          resume={resume}
        />
      )}

      {inRoom && chatOpen && (
        <ChatBox
          messages={chatMessages}
          onSendMessage={sendMessage}
          myPlayerId={playerId}
          onClose={closeChat}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          audio={audio}
          onChangeAudio={changeAudio}
          onOpenRules={atTable ? openRules : undefined}
          room={inRoom ? { code: roomCode!, onExit: askLeave } : undefined}
          onClose={closeSettings}
        />
      )}

      {inRoom && leaveAsk && (
        <Modal title="Leave Game?" ribbon="red" onClose={stay}>
          <div className="notice">
            <BackIcon width={64} height={64} />
            <p>
              {gameRunning
                ? 'Your cards will be played for you until you come back. You can return from the home screen.'
                : atTable
                  ? 'You’ll go back to the home screen.'
                  : 'You’ll give up your seat in this room.'}
            </p>
            <div className="leave-actions">
              <button type="button" className="btn btn-blue btn-lg" onClick={stay}><span>Stay</span></button>
              <button type="button" className="btn btn-red btn-lg" onClick={confirmLeave}><span>Leave</span></button>
            </div>
          </div>
        </Modal>
      )}

      {rulesOpen && <RulesPanel onClose={closeRules} />}

      {connectionLost && (
        <Modal title="Connection Lost" ribbon="red">
          <div className="notice">
            <WifiOffIcon width={72} height={72} />
            <p className="display">We lost the connection to the game server.</p>
            <p>Check your internet, then reload to reconnect. If you were in a game, we’ll put you back in your seat.</p>
            <button type="button" className="btn btn-lg btn-block" onClick={() => window.location.reload()}>
              <span>Reload</span>
            </button>
          </div>
        </Modal>
      )}

      {error && (
        <div className="toast" role="alert" key={errorSeq}>
          <AlertIcon />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="toast info" role="status" key={`n${notice.seq}`}>
          <span>{notice.text}</span>
        </div>
      )}
    </>
  );
}

export default App;
