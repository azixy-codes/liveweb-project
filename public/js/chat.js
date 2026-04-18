async function initChat() {
  const list = document.getElementById('chatMessages');
  const form = document.getElementById('chatForm');
  const input = document.getElementById('chatInput');

  // Charge l'historique
  const res = await fetch('/api/messages');
  const msgs = await res.json();
  msgs.forEach(m => appendMessage(m));
  scrollBottom();

  // Ecoute les nouveaux messages
  WL.on('chat', (m) => {
    appendMessage(m);
    scrollBottom();
  });

  // Envoi
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = input.value.trim();
    if (!content) return;
    WL.send({ type: 'chat', content });
    input.value = '';
  });

  function appendMessage(m) {
    const div = document.createElement('div');
    div.className = 'chat-msg' + (m.pseudo === WL.pseudo ? ' me' : '');
    div.innerHTML = `
      <div class="bubble">
        <div class="meta">
          <span class="pseudo">${WL.escapeHtml(m.pseudo)}</span>
          <span class="time">${WL.formatTime(m.created_at)}</span>
        </div>
        <div class="content">${WL.escapeHtml(m.content)}</div>
      </div>
    `;
    list.appendChild(div);
  }

  function scrollBottom() { list.scrollTop = list.scrollHeight; }
}
