function initScores() {
  refreshScores();
  // Rafraichit auto toutes les 5s tant que l'onglet est actif
  setInterval(() => {
    if (document.getElementById('tab-scores').classList.contains('active')) {
      refreshScores();
    }
  }, 5000);
}

async function refreshScores() {
  const res = await fetch('/api/scores');
  const rows = await res.json();
  const body = document.getElementById('scoresBody');
  body.innerHTML = '';
  rows.forEach((r, i) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="rank">${i + 1}</span></td>
      <td>${WL.escapeHtml(r.pseudo)}</td>
      <td>${r.messages_sent}</td>
      <td>${r.alerts_received}</td>
      <td>${r.video_sessions}</td>
      <td><strong>${r.total}</strong></td>
    `;
    body.appendChild(tr);
  });
}
