// Keyboard → chart actions. Pure (no DOM types), so Node tests it. The web layer listens only on the focused chart,
// never on window: no global hijack, safe in iframes and on pages with several charts (D66).

export type KeyAction =
  | { type: 'pan'; dx: number }
  | { type: 'zoom'; factor: number }
  | { type: 'fit' }
  | { type: 'live' }
  | { type: 'leave' };

/** The parts of a KeyboardEvent we read. */
export interface KeyLike {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export const KEY_PAN = 0.1; // of the plot width
export const KEY_PAN_FAST = 0.5; // with Shift
export const KEY_ZOOM = 1.25;

export const KEY_HELP =
  'Candlestick chart. Left and right arrows pan, up and down arrows or plus and minus zoom, F fits, ' +
  'End jumps to live, Escape hides the crosshair.';

export function keyAction(e: KeyLike, plotW: number): KeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null; // browser shortcuts (Ctrl+F, Ctrl+-, Alt+←) stay the browser's
  const step = Math.max(1, plotW) * (e.shiftKey ? KEY_PAN_FAST : KEY_PAN);
  switch (e.key) {
    case 'ArrowLeft':
      return { type: 'pan', dx: step }; // older bars come into view: the content moves right
    case 'ArrowRight':
      return { type: 'pan', dx: -step };
    case 'ArrowUp':
    case '+':
    case '=':
      return { type: 'zoom', factor: KEY_ZOOM };
    case 'ArrowDown':
    case '-':
    case '_':
      return { type: 'zoom', factor: 1 / KEY_ZOOM };
    case 'f':
    case 'F':
      return { type: 'fit' };
    case 'End':
      return { type: 'live' };
    case 'Escape':
      return { type: 'leave' };
    default:
      return null;
  }
}
