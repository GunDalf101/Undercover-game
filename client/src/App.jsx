import React, { useEffect } from 'react';
import { PENDING_CODE_KEY } from './state.jsx';
import { StateProvider, useGame } from './state.jsx';
import Home from './pages/Home.jsx';
import Lobby from './pages/Lobby.jsx';
import Game from './pages/Game.jsx';
import Results from './pages/Results.jsx';

// Deep-link support: /r/CODE prefills the join form. This runs at module load,
// before the first render, so Home can read the code when it mounts.
(function captureDeepLink() {
  const m = window.location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  if (!m) return;
  sessionStorage.setItem(PENDING_CODE_KEY, m[1].toUpperCase());
  window.history.replaceState({}, '', '/');
})();

function Shell() {
  const { state, dispatch, leaveRoom } = useGame();
  const { session, room, connected, wasKicked, error } = state;

  // Errors pushed by the server (e.g. a rejected action) fade out on their own.
  useEffect(() => {
    if (!error) return undefined;
    const t = setTimeout(() => dispatch({ type: 'error', value: null }), 5000);
    return () => clearTimeout(t);
  }, [error, dispatch]);

  let content;
  if (!session || !room) {
    content = <Home />;
  } else if (room.phase === 'lobby') {
    content = <Lobby />;
  } else if (room.phase === 'ended') {
    content = <Results />;
  } else {
    content = <Game />;
  }

  return (
    <div className="app">
      <header className="header">
        <div className="brand">
          <span className="logo">🕵️</span>
          <span className="brand-name">Undercover</span>
        </div>
        <div className="header-right">
          {!connected && <span className="pill offline">Reconnecting…</span>}
          {session && room && (
            <button className="link-btn" onClick={leaveRoom}>Leave room</button>
          )}
        </div>
      </header>
      {wasKicked && (
        <div className="banner banner-warn">You were removed from the room.</div>
      )}
      {error?.message && (
        <div className="banner banner-warn" role="alert">{error.message}</div>
      )}
      <main className="main">{content}</main>
      <footer className="footer">
        <small>Made for parties · no accounts · room codes only</small>
      </footer>
    </div>
  );
}

export default function App() {
  return (
    <StateProvider>
      <Shell />
    </StateProvider>
  );
}
