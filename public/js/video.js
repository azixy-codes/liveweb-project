function initVideo() {
  const localVideo = document.getElementById('localVideo');
  const remoteVideo = document.getElementById('remoteVideo');
  const statusEl = document.getElementById('rtcStatus');
  const joinBtn = document.getElementById('rtcJoin');
  const leaveBtn = document.getElementById('rtcLeave');
  const shareBtn = document.getElementById('rtcShare');
  const chatList = document.getElementById('rtcChat');
  const chatForm = document.getElementById('rtcChatForm');
  const chatInput = document.getElementById('rtcChatInput');

  let pc = null;
  let localStream = null;
  let screenStream = null;
  let isInitiator = false;

  const rtcConfig = {
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
  };

  joinBtn.addEventListener('click', joinRoom);
  leaveBtn.addEventListener('click', leaveRoom);
  shareBtn.addEventListener('click', toggleScreenShare);

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const content = chatInput.value.trim();
    if (!content) return;
    WL.send({ type: 'rtc-chat', content });
    appendChat(WL.pseudo, content);
    chatInput.value = '';
  });

  WL.on('rtc-joined', async (data, msg) => {
    statusEl.textContent = `Room ${msg.roomId} — en attente...`;
    // Si des peers sont déjà présents, on est l'initiateur
    isInitiator = msg.peers && msg.peers.length > 0;
    await setupPeer();
    if (isInitiator) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      WL.send({ type: 'rtc-signal', signal: { sdp: offer } });
    }
  });

  WL.on('rtc-peer-joined', (data, msg) => {
    statusEl.textContent = `${msg.pseudo || 'Peer'} a rejoint`;
  });

  WL.on('rtc-peer-left', (data, msg) => {
    statusEl.textContent = `${msg.pseudo || 'Peer'} est parti`;
    if (remoteVideo.srcObject) {
      remoteVideo.srcObject.getTracks().forEach(t => t.stop());
      remoteVideo.srcObject = null;
    }
  });

  WL.on('rtc-signal', async (data, msg) => {
    if (!pc) await setupPeer();
    const signal = msg.signal;
    if (signal.sdp) {
      await pc.setRemoteDescription(signal.sdp);
      if (signal.sdp.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        WL.send({ type: 'rtc-signal', signal: { sdp: answer } });
      }
      statusEl.textContent = 'Connecté';
    } else if (signal.candidate) {
      try { await pc.addIceCandidate(signal.candidate); } catch {}
    }
  });

  WL.on('rtc-chat', (data, msg) => {
    appendChat(msg.from, msg.content);
  });

  async function joinRoom() {
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localVideo.srcObject = localStream;
      WL.send({ type: 'rtc-join' });
      statusEl.textContent = 'Connexion...';
    } catch (e) {
      alert('Accès caméra/micro refusé : ' + e.message);
    }
  }

  async function setupPeer() {
    pc = new RTCPeerConnection(rtcConfig);
    if (localStream) {
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
    }
    pc.onicecandidate = (e) => {
      if (e.candidate) WL.send({ type: 'rtc-signal', signal: { candidate: e.candidate } });
    };
    pc.ontrack = (e) => {
      remoteVideo.srcObject = e.streams[0];
    };
    pc.onconnectionstatechange = () => {
      statusEl.textContent = 'État : ' + pc.connectionState;
    };
  }

  function leaveRoom() {
    WL.send({ type: 'rtc-leave' });
    if (pc) { pc.close(); pc = null; }
    if (localStream) { localStream.getTracks().forEach(t => t.stop()); localStream = null; }
    if (screenStream) { screenStream.getTracks().forEach(t => t.stop()); screenStream = null; }
    localVideo.srcObject = null;
    remoteVideo.srcObject = null;
    statusEl.textContent = 'Non connecté';
  }

  async function toggleScreenShare() {
    if (!pc) { alert('Rejoins une room d\'abord'); return; }
    if (screenStream) {
      // Repasse à la caméra
      const camTrack = localStream.getVideoTracks()[0];
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender && camTrack) await sender.replaceTrack(camTrack);
      screenStream.getTracks().forEach(t => t.stop());
      screenStream = null;
      localVideo.srcObject = localStream;
      shareBtn.textContent = 'Partage écran';
      return;
    }
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = screenStream.getVideoTracks()[0];
      const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
      if (sender) await sender.replaceTrack(screenTrack);
      localVideo.srcObject = screenStream;
      shareBtn.textContent = 'Arrêter partage';
      screenTrack.onended = () => toggleScreenShare();
    } catch (e) {
      console.warn(e);
    }
  }

  function appendChat(from, content) {
    const div = document.createElement('div');
    div.className = 'msg';
    div.innerHTML = `<span class="from">${WL.escapeHtml(from)}:</span> ${WL.escapeHtml(content)}`;
    chatList.appendChild(div);
    chatList.scrollTop = chatList.scrollHeight;
  }
}
