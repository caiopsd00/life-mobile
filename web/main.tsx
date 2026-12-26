// Install before any date math, as the phone does.
import '../core/shared/zoneOffsets';
import './device';
import { createRoot } from 'react-dom/client';
import { Life } from './Life';

// Safari has no such callback: what waits for the page to rest goes on right after what is running.
globalThis.requestIdleCallback ??= (job: IdleRequestCallback) => setTimeout(() => job({ didTimeout: false, timeRemaining: () => 8 }), 1) as unknown as number;
globalThis.cancelIdleCallback ??= id => clearTimeout(id ?? undefined);

createRoot(document.getElementById('root')!).render(<Life />);
