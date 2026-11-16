import { useEffect, useState } from 'react';

import { isShareAvailable } from '../lib/vizshare-client';
import ShareSheet from './ShareSheet';
import type { ShareSheetProps } from './ShareSheet';

export type ShareButtonProps = Omit<ShareSheetProps, 'onClose'>;

/**
 * Entry point in the tutorial header. Without the desktop broker there is
 * nothing to talk to, so the control says why instead of failing on click.
 */
export default function ShareButton(props: ShareButtonProps) {
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(isShareAvailable);

  // The desktop app injects `window.__vizshare` once the guest has loaded,
  // which can be a beat after this component's first paint. Re-check briefly
  // and on focus so the button enables without a manual reload.
  useEffect(() => {
    if (available) return;
    let attempts = 0;
    let timer = 0;
    const check = () => {
      if (isShareAvailable()) {
        setAvailable(true);
        return;
      }
      attempts += 1;
      if (attempts < 10) timer = window.setTimeout(check, 300);
    };
    timer = window.setTimeout(check, 300);
    const onFocus = () => setAvailable(isShareAvailable());
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [available]);

  if (!available) {
    return (
      <span className="share-wrap" title="Sharing needs the VClaw desktop app">
        <button type="button" className="share-btn" disabled aria-describedby="share-unavailable-note">
          Share this Viz
        </button>
        <span id="share-unavailable-note" className="sr-only">
          Sharing needs the VClaw desktop app.
        </span>
      </span>
    );
  }

  return (
    <>
      <button type="button" className="share-btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Share this Viz
      </button>
      {open && <ShareSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
