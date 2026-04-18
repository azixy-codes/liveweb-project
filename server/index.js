const express = require('express');
const cookieParser = require('cookie-parser');
const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');
const db = require('./db');

const app = express();
const server = http.createServer(app);

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------- AUTH ----------
function requireAuth(req, res, next) {
  const pseudo = req.cookies.pseudo;
  if (!pseudo) return res.status(401).json({ error: 'Non connecté' });
  req.pseudo = pseudo;
  next();
}

app.post('/api/login', (req, res) => {
  const { pseudo } = req.body;
  if (!pseudo || !/^[a-zA-Z0-9_-]{2,20}$/.test(pseudo)) {
    return res.status(400).json({ error: 'Pseudo invalide (2-20 caractères, lettres/chiffres/_-)' });
  }
  const existing = db.prepare('SELECT pseudo FROM users WHERE pseudo = ?').get(pseudo);
  if (!existing) {
    db.prepare('INSERT INTO users (pseudo, created_at) VALUES (?, ?)').run(pseudo, Date.now());
    db.prepare('INSERT OR IGNORE INTO scores (pseudo) VALUES (?)').run(pseudo);
  }
  res.cookie('pseudo', pseudo, { httpOnly: false, maxAge: 24 * 60 * 60 * 1000 });
  res.json({ pseudo });
});

app.post('/api/logout', (req, res) => {
  res.clearCookie('pseudo');
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const pseudo = req.cookies.pseudo;
  if (!pseudo) return res.status(401).json({ error: 'Non connecté' });
  res.json({ pseudo });
});

// ---------- MESSAGES ----------
app.get('/api/messages', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT pseudo, content, created_at FROM messages ORDER BY id DESC LIMIT 50').all();
  res.json(rows.reverse());
});

// ---------- NOTIFICATIONS ----------
app.get('/api/notifications', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, level, message, created_at FROM notifications ORDER BY id DESC LIMIT 30').all();
  res.json(rows.reverse());
});

app.post('/api/notifications', requireAuth, (req, res) => {
  const { level, message } = req.body;
  if (!['info', 'warning', 'critical'].includes(level) || !message) {
    return res.status(400).json({ error: 'Données invalides' });
  }
  const info = db.prepare('INSERT INTO notifications (level, message, created_at) VALUES (?, ?, ?)').run(level, message, Date.now());
  const notif = { id: Number(info.lastInsertRowid), level, message, created_at: Date.now() };
  broadcast({ type: 'notification', data: notif });
  res.json(notif);
});

// ---------- SCORES ----------
app.get('/api/scores', requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT pseudo, messages_sent, alerts_received, video_sessions,
           (messages_sent + alerts_received + video_sessions * 3) AS total
    FROM scores ORDER BY total DESC LIMIT 20
  `).all();
  res.json(rows);
});

function incScore(pseudo, field) {
  db.prepare('INSERT OR IGNORE INTO scores (pseudo) VALUES (?)').run(pseudo);
  db.prepare(`UPDATE scores SET ${field} = ${field} + 1 WHERE pseudo = ?`).run(pseudo);
}

// ---------- USERS ONLINE ----------
app.get('/api/users/online', requireAuth, (req, res) => {
  res.json([...onlineUsers.keys()]);
});

// ---------- SSE DASHBOARD ----------
const sseClients = new Set();
let lastAlert = 0;

app.get('/api/dashboard/stream', (req, res) => {
  const pseudo = req.cookies.pseudo;
  if (!pseudo) return res.status(401).end();
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive'
  });
  res.write('retry: 3000\n\n');
  const client = { res, pseudo };
  sseClients.add(client);
  req.on('close', () => sseClients.delete(client));
});

function generateMetrics() {
  // CPU/RAM simulés avec variation réaliste
  const t = Date.now() / 1000;
  const cpu = Math.min(100, Math.max(5, 40 + 30 * Math.sin(t / 10) + (Math.random() - 0.5) * 20));
  const ram = Math.min(100, Math.max(10, 55 + 20 * Math.cos(t / 15) + (Math.random() - 0.5) * 15));
  return {
    cpu: Math.round(cpu * 10) / 10,
    ram: Math.round(ram * 10) / 10,
    ts: Date.now()
  };
}

setInterval(() => {
  const metrics = generateMetrics();
  const payload = `data: ${JSON.stringify(metrics)}\n\n`;
  for (const c of sseClients) {
    try { c.res.write(payload); } catch {}
  }

  // Alertes si seuil dépassé (max 1 alerte toutes les 10s)
  if ((metrics.cpu > 85 || metrics.ram > 85) && Date.now() - lastAlert > 10000) {
    lastAlert = Date.now();
    const level = (metrics.cpu > 95 || metrics.ram > 95) ? 'critical' : 'warning';
    const message = `Seuil dépassé : CPU ${metrics.cpu}% / RAM ${metrics.ram}%`;
    const info = db.prepare('INSERT INTO notifications (level, message, created_at) VALUES (?, ?, ?)').run(level, message, Date.now());
    const notif = { id: Number(info.lastInsertRowid), level, message, created_at: Date.now() };
    broadcast({ type: 'notification', data: notif });
    // Incrémente alerts_received pour chaque user connecté
    for (const pseudo of onlineUsers.keys()) incScore(pseudo, 'alerts_received');
  }
}, 2000);

// ---------- WEBSOCKET ----------
const wss = new WebSocketServer({ server, path: '/ws' });
const onlineUsers = new Map(); // pseudo -> Set<WebSocket>
const rtcRooms = new Map();    // roomId -> [{ pseudo, ws }]

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const sockets of onlineUsers.values()) {
    for (const ws of sockets) {
      if (ws.readyState === ws.OPEN) ws.send(data);
    }
  }
}

function sendOnlineList() {
  broadcast({ type: 'users', data: [...onlineUsers.keys()] });
}

wss.on('connection', (ws, req) => {
  // Lecture cookie pour pseudo
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/pseudo=([^;]+)/);
  const pseudo = match ? decodeURIComponent(match[1]) : null;
  if (!pseudo) { ws.close(); return; }

  ws.pseudo = pseudo;
  if (!onlineUsers.has(pseudo)) onlineUsers.set(pseudo, new Set());
  onlineUsers.get(pseudo).add(ws);
  sendOnlineList();

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'chat') {
      const content = String(msg.content || '').slice(0, 500).trim();
      if (!content) return;
      const created_at = Date.now();
      db.prepare('INSERT INTO messages (pseudo, content, created_at) VALUES (?, ?, ?)').run(pseudo, content, created_at);
      incScore(pseudo, 'messages_sent');
      broadcast({ type: 'chat', data: { pseudo, content, created_at } });
    }

    else if (msg.type === 'rtc-join') {
      // Rejoint la 1ère room avec < 2 personnes, sinon en crée une
      let room = null, roomId = null;
      for (const [id, members] of rtcRooms) {
        if (members.length < 2 && !members.find(m => m.pseudo === pseudo)) { room = members; roomId = id; break; }
      }
      if (!room) {
        roomId = 'room-' + Math.random().toString(36).slice(2, 8);
        room = [];
        rtcRooms.set(roomId, room);
      }
      room.push({ pseudo, ws });
      ws.rtcRoom = roomId;
      incScore(pseudo, 'video_sessions');
      ws.send(JSON.stringify({ type: 'rtc-joined', roomId, peers: room.filter(m => m.ws !== ws).map(m => m.pseudo) }));
      // Prévenir les autres
      for (const m of room) {
        if (m.ws !== ws && m.ws.readyState === m.ws.OPEN) {
          m.ws.send(JSON.stringify({ type: 'rtc-peer-joined', pseudo }));
        }
      }
    }

    else if (msg.type === 'rtc-signal') {
      // Relai des offres / réponses / ICE candidates
      const room = rtcRooms.get(ws.rtcRoom);
      if (!room) return;
      for (const m of room) {
        if (m.ws !== ws && m.ws.readyState === m.ws.OPEN) {
          m.ws.send(JSON.stringify({ type: 'rtc-signal', from: pseudo, signal: msg.signal }));
        }
      }
    }

    else if (msg.type === 'rtc-chat') {
      const room = rtcRooms.get(ws.rtcRoom);
      if (!room) return;
      const content = String(msg.content || '').slice(0, 500);
      for (const m of room) {
        if (m.ws.readyState === m.ws.OPEN) {
          m.ws.send(JSON.stringify({ type: 'rtc-chat', from: pseudo, content }));
        }
      }
    }

    else if (msg.type === 'rtc-leave') {
      leaveRoom(ws);
    }
  });

  ws.on('close', () => {
    leaveRoom(ws);
    const set = onlineUsers.get(pseudo);
    if (set) {
      set.delete(ws);
      if (set.size === 0) onlineUsers.delete(pseudo);
    }
    sendOnlineList();
  });
});

function leaveRoom(ws) {
  const roomId = ws.rtcRoom;
  if (!roomId) return;
  const room = rtcRooms.get(roomId);
  if (!room) return;
  const idx = room.findIndex(m => m.ws === ws);
  if (idx >= 0) room.splice(idx, 1);
  for (const m of room) {
    if (m.ws.readyState === m.ws.OPEN) {
      m.ws.send(JSON.stringify({ type: 'rtc-peer-left', pseudo: ws.pseudo }));
    }
  }
  if (room.length === 0) rtcRooms.delete(roomId);
  ws.rtcRoom = null;
}

// ---------- START ----------
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`WebLive en écoute sur http://localhost:${PORT}`);
});
