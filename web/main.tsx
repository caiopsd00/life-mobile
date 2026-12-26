// Install before any date math, as the phone does.
import '../core/shared/zoneOffsets';
import './device';
import { createRoot } from 'react-dom/client';
import { Life } from './Life';

// Safari has no such callback: what waits for the page to rest goes on right after what is running.
globalThis.requestIdleCallback ??= (job: IdleRequestCallback) => setTimeout(() => job({ didTimeout: false, timeRemaining: () => 8 }), 1) as unknown as number;
globalThis.cancelIdleCallback ??= id => clearTimeout(id ?? undefined);

// A button that is only a drawing says what it does when the mouse stops over it.
document.addEventListener('mouseover', ({ target }) => {
  const button = (target as Element).closest<HTMLElement>('[role="button"][aria-label]');
  if (button && !button.title && (button.textContent ?? '').length <= 1) button.title = button.ariaLabel!;
});

createRoot(document.getElementById('root')!).render(<Life />);
