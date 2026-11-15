// ============================================
// HUKUM - INVITE (copy link / native share)
// ============================================

import { useEffect, useRef, useState } from 'react';
import { inviteLink } from '../../roomLink';

export function useInvite(roomCode: string) {
    const [copied, setCopied] = useState(false);
    const timer = useRef<number | undefined>(undefined);
    useEffect(() => () => window.clearTimeout(timer.current), []);

    const link = inviteLink(roomCode);
    const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(link);
            setCopied(true);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 1600);
        } catch {
            // Clipboard unavailable (insecure origin); the code stays visible and selectable
        }
    };

    const share = async () => {
        try {
            await navigator.share({ title: 'Hukum', text: 'Join my Hukum game!', url: link });
        } catch {
            // Share sheet dismissed
        }
    };

    return { link, copied, copy, share, canShare };
}
