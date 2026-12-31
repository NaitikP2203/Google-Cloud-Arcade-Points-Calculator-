// Real-time Server-Sent Events (SSE) stream pushing official Google Arcade updates instantly
const live = require('./arcade-live.js');

const clients = new Set();
let pollTimer = null;
let heartbeatTimer = null;
let lastVersion = '';
const POLL_MS = 10 * 1000;
const HEARTBEAT_MS = 15 * 1000;

function broadcast(eventName, payload) {
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of [...clients]) {
    try {
      client.write(msg);
    } catch (_) {
      clients.delete(client);
    }
  }
}

async function checkAndPush(force = false) {
  if (clients.size === 0) return;
  try {
    const data = await live.fetchLiveArcadeData(force);
    if (!data) return;
    if (data.version && data.version !== lastVersion) {
      const hadPrev = Boolean(lastVersion);
      lastVersion = data.version;
      broadcast(hadPrev ? 'update' : 'snapshot', data);
    } else {
      // Send lightweight check timestamp so clients show accurate "checked Xs ago"
      broadcast('heartbeat', { fetchedAt: data.fetchedAt, version: data.version });
    }
  } catch (_) {}
}

function startWatchers() {
  if (!pollTimer) {
    pollTimer = setInterval(() => { checkAndPush(true); }, POLL_MS);
    if (pollTimer.unref) pollTimer.unref();
  }
  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      for (const client of [...clients]) {
        try {
          client.write(': keepalive\n\n');
        } catch (_) {
          clients.delete(client);
        }
      }
    }, HEARTBEAT_MS);
    if (heartbeatTimer.unref) heartbeatTimer.unref();
  }
}

function stopWatchersIfIdle() {
  if (clients.size > 0) return;
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

module.exports = async (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  if (typeof res.flushHeaders === 'function') res.flushHeaders();
  res.write('retry: 3000\n\n');

  clients.add(res);
  startWatchers();

  const cached = live.getCachedArcadeData();
  if (cached) {
    lastVersion = cached.version || lastVersion;
    res.write(`event: snapshot\ndata: ${JSON.stringify(cached)}\n\n`);
  } else {
    try {
      const fresh = await live.fetchLiveArcadeData(false);
      if (fresh && clients.has(res)) {
        lastVersion = fresh.version || lastVersion;
        res.write(`event: snapshot\ndata: ${JSON.stringify(fresh)}\n\n`);
      }
    } catch (_) {}
  }

  req.on('close', () => {
    clients.delete(res);
    stopWatchersIfIdle();
  });
};
