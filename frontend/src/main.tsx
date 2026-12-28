import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import './index.css';

const UPDATE_THROTTLE_MS = 30_000;
const UPDATE_INTERVAL_MS = 15 * 60 * 1000;

registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) {
      return;
    }

    let lastCheck = Date.now();

    const checkForUpdate = () => {
      if (Date.now() - lastCheck < UPDATE_THROTTLE_MS || !navigator.onLine) {
        return;
      }
      lastCheck = Date.now();
      void registration.update().catch(() => {});
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        checkForUpdate();
      }
    });
    window.addEventListener('online', checkForUpdate);
    window.setInterval(checkForUpdate, UPDATE_INTERVAL_MS);
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
