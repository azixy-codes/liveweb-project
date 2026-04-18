async function initNotifications() {
  const list = document.getElementById('notifList');

  // Charge historique
  const res = await fetch('/api/notifications');
  const notifs = await res.json();
  notifs.forEach(n => prepend(n));

  // Live
  WL.on('notification', prepend);

  function prepend(n) {
    const div = document.createElement('div');
    div.className = 'notif ' + n.level;
    div.innerHTML = `
      <span class="level">${n.level}</span>
      <span class="time">${WL.formatTime(n.created_at)}</span>
      ${WL.escapeHtml(n.message)}
    `;
    list.insertBefore(div, list.firstChild);
  }
}
