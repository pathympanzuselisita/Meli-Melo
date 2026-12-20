// Serveur de Méli-Mélo : sert le jeu et relaie la présence des joueurs entre eux (WebSocket /ws).
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const ROOT = __dirname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.glb': 'model/gltf-binary', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' };
const PUBLIC = new Set(['index.html']); // fichiers servis à la racine ; le dossier avatars/ est servi en entier

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (p === '/') p = '/index.html';
  const rel = p.slice(1);
  const ok = PUBLIC.has(rel) || (/^(avatars|logos)\/[\w.-]+$/.test(rel));
  const file = path.join(ROOT, rel);
  if (!ok || !file.startsWith(ROOT)) { res.writeHead(404); return res.end('Introuvable'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Introuvable'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': /^(avatars|logos)\//.test(rel) ? 'public, max-age=604800' : 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
});

// Salons : nom -> Map(id -> { ws, p })
const rooms = new Map();
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
let next = 1;

function broadcast(room, msg, except) {
  const data = JSON.stringify(msg);
  for (const [id, c] of room) if (id !== except && c.ws.readyState === 1) c.ws.send(data);
}

wss.on('connection', ws => {
  const id = 'p' + (next++).toString(36) + Math.random().toString(36).slice(2, 7);
  let room = null, name = null;
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'join' && !room && typeof m.room === 'string' && m.room.length <= 64) {
      name = m.room;
      if (!rooms.has(name)) rooms.set(name, new Map());
      room = rooms.get(name);
      // Salle commune des amis (présence + invitations) : plus large qu'un salon de partie
      if (room.size >= (name === 'melimelo-hub' ? 2000 : 16)) { ws.close(4001, 'salon plein'); room = null; return; }
      const peers = {};
      for (const [k, c] of room) peers[k] = c.p;
      room.set(id, { ws, p: {} });
      ws.send(JSON.stringify({ t: 'hello', id, peers }));
    } else if (m.t === 'pres' && room && m.p && typeof m.p === 'object' && (name !== 'melimelo-hub' || raw.length <= 8192)) {
      room.get(id).p = m.p;
      broadcast(room, { t: 'pres', id, p: m.p }, id);
    } else if (m.t === 'sig' && room && typeof m.to === 'string' && m.d && typeof m.d === 'object' && raw.length <= 32768) {
      // Chat vocal (Murder) : messages de connexion WebRTC transmis à un seul joueur du même salon
      const c = room.get(m.to);
      if (c && c.ws.readyState === 1) c.ws.send(JSON.stringify({ t: 'sig', from: id, d: m.d }));
    }
  });
  ws.on('close', () => {
    if (!room) return;
    room.delete(id);
    broadcast(room, { t: 'bye', id });
    if (!room.size) rooms.delete(name);
  });
});

// Coupe les connexions mortes
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 15000);

server.listen(PORT, () => console.log('Méli-Mélo en ligne sur le port ' + PORT));
