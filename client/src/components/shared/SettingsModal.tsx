// ============================================
// HUKUM - SETTINGS
// Music and sound effects (on/off + volume), vibration, How to Play.
// ============================================

import { useId } from 'react';
import { Modal } from '../ui/Modal';
import { BackIcon, BookIcon, CheckIcon, CopyIcon, MusicIcon, ShareIcon, SoundIcon, VibrateIcon } from '../ui/Icons';
import { canVibrate } from '../../audio/haptics';
import type { AudioPrefs } from '../../prefs';
import { useInvite } from './useInvite';

interface SettingsModalProps {
    audio: AudioPrefs;
    onChangeAudio: (next: Partial<AudioPrefs>) => void;
    /** Shown only where there is no other How to Play button (the game table) */
    onOpenRules?: () => void;
    /** In a room: show its code, invite actions and Exit to lobby */
    room?: { code: string; onExit: () => void };
    onClose: () => void;
}

export function SettingsModal({ audio, onChangeAudio, onOpenRules, room, onClose }: SettingsModalProps) {
    return (
        <Modal title="Settings" onClose={onClose}>
            <div className="panel-body settings-body">
            {room && <RoomSection code={room.code} onExit={room.onExit} />}
            <div className="well settings-list">
                <AudioRow
                    label="Music"
                    icon={<MusicIcon muted={!audio.musicOn} width={32} height={32} />}
                    on={audio.musicOn}
                    volume={audio.musicVolume}
                    onToggle={() => onChangeAudio({ musicOn: !audio.musicOn })}
                    onVolume={v => onChangeAudio({ musicVolume: v })}
                />
                <AudioRow
                    label="Sound effects"
                    icon={<SoundIcon muted={!audio.sfxOn} width={32} height={32} />}
                    on={audio.sfxOn}
                    volume={audio.sfxVolume}
                    onToggle={() => onChangeAudio({ sfxOn: !audio.sfxOn })}
                    onVolume={v => onChangeAudio({ sfxVolume: v })}
                />
                {canVibrate() && (
                    <div className="list-row">
                        <VibrateIcon width={32} height={32} />
                        <span className="list-row-label">Vibration</span>
                        <button
                            type="button"
                            role="switch"
                            className="toggle"
                            aria-checked={audio.vibration}
                            aria-label="Vibration"
                            onClick={() => onChangeAudio({ vibration: !audio.vibration })}
                        />
                    </div>
                )}
                {onOpenRules && (
                    <div className="list-row">
                        <BookIcon width={32} height={32} />
                        <span className="list-row-label">How to Play</span>
                        <button type="button" className="btn btn-sm" onClick={onOpenRules}>
                            Open
                        </button>
                    </div>
                )}
            </div>
            <p className="settings-credits">
                Music: “Happy Vibes” by Ruskerdax, “Party Theme” by gilzoide. Sounds: Kenney. All CC0.
            </p>
            </div>
        </Modal>
    );
}

function RoomSection({ code, onExit }: { code: string; onExit: () => void }) {
    const { copied, copy, share, canShare } = useInvite(code);
    return (
        <div className="well settings-room">
            <div className="settings-room-code">
                <span className="settings-room-label">Room Code</span>
                <span className="settings-room-value display" aria-label={code.split('').join(' ')}>{code}</span>
            </div>
            <div className="settings-room-actions">
                <button type="button" className="btn btn-blue btn-sm" onClick={copy}>
                    {copied ? <><CheckIcon /><span>Copied!</span></> : <><CopyIcon /><span>Copy link</span></>}
                </button>
                {canShare && (
                    <button type="button" className="btn btn-yellow btn-sm" onClick={share}>
                        <ShareIcon /><span>Share</span>
                    </button>
                )}
            </div>
            <button type="button" className="btn btn-red btn-block settings-exit" onClick={onExit}>
                <BackIcon /><span>Exit to Lobby</span>
            </button>
        </div>
    );
}

interface AudioRowProps {
    label: string;
    icon: React.ReactNode;
    on: boolean;
    volume: number;
    onToggle: () => void;
    onVolume: (v: number) => void;
}

function AudioRow({ label, icon, on, volume, onToggle, onVolume }: AudioRowProps) {
    const id = useId();
    const pct = Math.round(volume * 100);
    return (
        <div className={`list-row audio-row ${on ? '' : 'off'}`}>
            <div className="audio-row-top">
                {icon}
                <span className="list-row-label" id={`${id}-label`}>{label}</span>
                <button
                    type="button"
                    role="switch"
                    className="toggle"
                    aria-checked={on}
                    aria-labelledby={`${id}-label`}
                    onClick={onToggle}
                />
            </div>
            <input
                type="range"
                className="slider"
                min={0}
                max={100}
                step={5}
                value={pct}
                disabled={!on}
                aria-label={`${label} volume`}
                aria-valuetext={`${pct}%`}
                style={{ '--pct': `${pct}%` } as React.CSSProperties}
                onChange={e => onVolume(Number(e.target.value) / 100)}
            />
        </div>
    );
}
