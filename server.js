// Serveur de Méli-Mélo : sert le jeu et relaie la présence des joueurs entre eux (WebSocket /ws).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 10000;
const ROOT = __dirname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.glb': 'model/gltf-binary', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.gltf': 'model/gltf+json', '.ico': 'image/x-icon' };
const PUBLIC = new Set(['index.html']); // fichiers servis à la racine ; le dossier avatars/ est servi en entier

// Badge PGU : le launcher Play Games Universe ouvre le jeu avec #pgu=<badge signé>. On vérifie ici sa signature
// (clé publique Ed25519 du launcher) et on renvoie au jeu le pseudo, la photo et les amis (identifiants PGU).
const PGU_URL = (process.env.PGU_URL || 'https://playgamesuniverse.netlify.app').replace(/\/+$/, '');
const PGU_HOSTS = [PGU_URL, 'https://playgamesuniverse.netlify.app', 'https://pathysgaminguniverse.netlify.app'];
let pguKey = null;
function pguPublicKey() {
  if (!pguKey) pguKey = fetch(`${PGU_URL}/api/public-key`, { signal: AbortSignal.timeout(10000) })
    .then(r => { if (!r.ok) throw new Error('clé PGU : HTTP ' + r.status); return r.json(); })
    .then(j => crypto.createPublicKey({ key: Buffer.from(j.key, 'base64'), format: 'der', type: 'spki' }))
    .catch(e => { pguKey = null; throw e; });
  return pguKey;
}
async function pguVerify(token) {
  const [p, s] = String(token || '').split('.');
  if (!p || !s || p.length > 8000 || s.length > 200) return null;
  const key = await pguPublicKey();
  if (!crypto.verify(null, Buffer.from(p), key, Buffer.from(s, 'base64url'))) return null;
  let c; try { c = JSON.parse(Buffer.from(p, 'base64url').toString()); } catch { return null; }
  if (c.iss !== 'pgu' || c.aud !== 'melimelo' || !(c.exp * 1000 > Date.now()) || typeof c.sub !== 'string' || typeof c.name !== 'string') return null;
  const avatar = typeof c.avatar === 'string' && c.avatar.length <= 300 && PGU_HOSTS.some(h => c.avatar.startsWith(h + '/api/avatar/')) ? c.avatar : null;
  const friends = Array.isArray(c.friends) ? c.friends.filter(x => typeof x === 'string' && x.length <= 64).slice(0, 300) : [];
  return { id: c.sub.slice(0, 64), name: c.name.slice(0, 16), avatar, friends };
}

// chat vocal de proximité : STUN public + relais TURN Metered (réseaux fermés : 4G, box, école…)
// Deux façons de le régler sur Render : TURN_USER + TURN_PASS (identifiants fixes de Metered, TURN_URL pour un autre fournisseur),
// ou METERED_APP (le nom avant .metered.live) + METERED_API_KEY (identifiants demandés à Metered, renouvelés toutes les heures).
const METERED_URLS = ['stun:stun.relay.metered.ca:80', 'turn:global.relay.metered.ca:80', 'turn:global.relay.metered.ca:80?transport=tcp',
  'turn:global.relay.metered.ca:443', 'turns:global.relay.metered.ca:443?transport=tcp'];
const STUN = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];
let iceCache = null, iceAt = 0;
async function iceServers() {
  const E = process.env;
  if (E.TURN_USER && E.TURN_PASS) {
    const urls = E.TURN_URL ? E.TURN_URL.split(',').map(u => u.trim()).filter(Boolean) : METERED_URLS;
    return [...STUN, { urls, username: E.TURN_USER.trim(), credential: E.TURN_PASS.trim() }];
  }
  if (E.METERED_APP && E.METERED_API_KEY) {
    if (iceCache && Date.now() - iceAt < 3600e3) return iceCache;
    try {
      const app = E.METERED_APP.trim().replace(/^https?:\/\//, '').replace(/\.metered\.live.*$/, '');
      const r = await fetch(`https://${app}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(E.METERED_API_KEY.trim())}`);
      const l = await r.json();
      if (r.ok && Array.isArray(l) && l.length) { iceCache = [...STUN, ...l]; iceAt = Date.now(); return iceCache; }
      console.warn('Metered : réponse inattendue', r.status);
    } catch (e) { console.warn('Metered injoignable', e.message); }
    if (iceCache) return iceCache;
  }
  return STUN;
}

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (p === '/ice') { iceServers().then(l => { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(l)); }); return; }
  if (p === '/pgu' && req.method === 'POST') { // vérification du badge PGU
    let body = '';
    req.on('data', d => { body += d; if (body.length > 10000) req.destroy(); });
    req.on('end', async () => {
      let r = null; try { r = await pguVerify(JSON.parse(body).t); } catch {}
      res.writeHead(r ? 200 : 401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(r || { error: 'Badge PGU invalide ou expiré' }));
    });
    return;
  }
  if (p === '/') p = '/index.html';
  const rel = p.slice(1);
  const ok = PUBLIC.has(rel) || (/^(avatars|logos|audio|audio\/sfx|models\/weapons|models\/props|textures)\/[\w.-]+$/.test(rel));
  const file = path.join(ROOT, rel);
  if (!ok || !file.startsWith(ROOT)) { res.writeHead(404); return res.end('Introuvable'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('Introuvable'); }
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': /^(avatars|logos|audio|models|textures)\//.test(rel) ? 'public, max-age=604800' : 'no-cache',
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
