'use strict';
// A loopback-only endpoint the macOS widget reads. A WidgetKit extension runs
// sandboxed in its own process and cannot see this app's files, but it can
// make a request to 127.0.0.1. The payload is the same numbers the widget
// shows: no keys, no account names.

const http = require('node:http');

const PORT = 47615;

function publicSnapshot(snapshot) {
  return {
    generatedAt: snapshot.generatedAt,
    sources: snapshot.sources.map((s) => ({
      id: s.id, provider: s.provider, kind: s.kind, name: s.label ? `${s.name} · ${s.label}` : s.name, status: s.status,
      stale: s.stale, plan: s.plan,
      meters: s.meters.map(({ key, label, usedPct, resetsAt }) => ({ key, label, usedPct, resetsAt })),
      credits: s.credits ? { label: s.credits.label, unit: s.credits.unit, used: s.credits.used, limit: s.credits.limit, usedPct: s.credits.usedPct } : null,
      spend: s.spend ? { today: s.spend.today, month: s.spend.month } : null,
      balance: s.balance ? { remaining: s.balance.remaining, total: s.balance.total } : null,
    })),
  };
}

function startServer(getSnapshot) {
  const server = http.createServer((req, res) => {
    // Refuse anything that is not a plain local request for the one path; a
    // web page in a browser cannot read this (no CORS headers, Host is checked).
    const host = (req.headers.host || '').split(':')[0];
    if (req.method !== 'GET' || req.url !== '/v1/snapshot' || !['127.0.0.1', 'localhost'].includes(host)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(publicSnapshot(getSnapshot())));
  });
  server.on('error', () => { /* port taken: the native widget shows "open Headroom" */ });
  server.listen(PORT, '127.0.0.1');
  return server;
}

module.exports = { startServer, publicSnapshot, PORT };
