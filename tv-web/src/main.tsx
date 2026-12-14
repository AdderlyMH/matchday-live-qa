import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createKeyMaker } from './app/api';
import { AppStore } from './app/app-store';
import { readSettings } from './app/settings';
import { App } from './components/App';
import { browserScheduler } from './logic/scheduler';
import { browserSocketFactory } from './logic/socket';
import './styles/app.css';

// The only place that touches browser globals: everything else gets them injected.
const settings = readSettings(window.location.search);
const store = new AppStore({
  settings,
  pageUrl: window.location.href,
  fetch: (url, init) => window.fetch(url, init),
  createSocket: browserSocketFactory(WebSocket),
  scheduler: browserScheduler(window),
  monotonic: () => performance.now(),
  newKey: createKeyMaker(settings.member, window.crypto),
});

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root');
createRoot(root).render(
  <StrictMode>
    <App store={store} />
  </StrictMode>,
);
store.start();
