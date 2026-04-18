// Vérifie qu'on est connecté + initialise les éléments partagés
const WL = {
  pseudo: null,
  ws: null,
  handlers: {} // type -> [callbacks]
};

async function init() {
  const res = await fetch('/api/me');
  if (!res.ok) { location.href = '/'; return; }
  const data = await res.json();
  WL.pseudo = data.pseudo;
  document.getElementById('meLabel').textContent = '👤 ' + WL.pseudo;

  setupTabs();
  setupLogout();
  connectWS();

  // Initialise chaque module (les fichiers définissent ces fonctions)
  if (window.initChat) initChat();
  if (window.initDashboard) initDashboard();
  if (window.initNotifications) initNotifications();
  if (window.initScores) initScores();
  if (window.initVideo) initVideo();
}

function setupTabs() {
  const buttons = document.querySelectorAll('.sidebar nav button');
  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      buttons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
      // Hook pour rafraichir les scores à l'ouverture
      if (btn.dataset.tab === 'scores' && window.refreshScores) refreshScores();
    });
  });
}

function setupLogout() {
  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/';
  });
}

function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  WL.ws = new WebSocket(`${proto}://${location.host}/ws`);

  WL.ws.addEventListener('message', (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    const cbs = WL.handlers[msg.type] || [];
    cbs.forEach(cb => cb(msg.data, msg));

    if (msg.type === 'users') updateOnlineList(msg.data);
    if (msg.type === 'notification') showToast(msg.data);
  });

  WL.ws.addEventListener('close', () => {
    // Tentative de reconnexion simple
    setTimeout(connectWS, 2000);
  });
}

function on(type, cb) {
  if (!WL.handlers[type]) WL.handlers[type] = [];
  WL.handlers[type].push(cb);
}
WL.on = on;

function send(obj) {
  if (WL.ws && WL.ws.readyState === WebSocket.OPEN) {
    WL.ws.send(JSON.stringify(obj));
  }
}
WL.send = send;

function updateOnlineList(users) {
  const ul = document.getElementById('onlineList');
  ul.innerHTML = '';
  users.forEach(u => {
    const li = document.createElement('li');
    li.textContent = u + (u === WL.pseudo ? ' (toi)' : '');
    ul.appendChild(li);
  });
}

function showToast(notif) {
  const wrap = document.getElementById('toastWrap');
  const el = document.createElement('div');
  el.className = 'toast ' + notif.level;
  el.innerHTML = `<strong>${notif.level.toUpperCase()}</strong><br>${escapeHtml(notif.message)}`;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 5000);
}
WL.showToast = showToast;

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
WL.escapeHtml = escapeHtml;

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}
WL.formatTime = formatTime;

init();
