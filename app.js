// Global state
let socket = null;
let currentUser = null;
let currentRoom = null;
let currentRoomData = null;
let isRecording = false;
let mediaRecorder = null;
let audioChunks = [];
let typingTimeout = null;
let recordingTimer = null;
let recordingSeconds = 0;
let availableUsers = [];
let usersRefreshTimer = null;

// API configuration
const DEFAULT_API_URL = 'http://localhost:3000';
const API_URL = (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') && window.location.port === '5500'
  ? DEFAULT_API_URL
  : window.location.origin;

// Language names
const LANG_NAMES = {
  en:'English', hi:'Hindi', mr:'Marathi', gu:'Gujarati', bn:'Bengali',
  ta:'Tamil', te:'Telugu', es:'Spanish', fr:'French', de:'German',
  zh:'Chinese', ar:'Arabic', pt:'Portuguese', ru:'Russian',
  ja:'Japanese', ko:'Korean', it:'Italian'
};

// MyMemory language codes
const MYMEMORY_CODES = {
  zh: 'zh-CN', mr: 'mr-IN', hi: 'hi-IN',
  gu: 'gu-IN', bn: 'bn-IN', ta: 'ta-IN', te: 'te-IN'
};

// TTS language codes
const TTS_LANG = {
  en:'en-US', hi:'hi-IN', mr:'mr-IN', gu:'gu-IN', bn:'bn-IN',
  ta:'ta-IN', te:'te-IN', es:'es-ES', fr:'fr-FR', de:'de-DE',
  zh:'zh-CN', ar:'ar-SA', pt:'pt-BR', ru:'ru-RU',
  ja:'ja-JP', ko:'ko-KR', it:'it-IT'
};

// XSS-safe HTML escaper
function escapeHTML(str) {
  if (!str) return '';
  const d = document.createElement('div');
  d.appendChild(document.createTextNode(str));
  return d.innerHTML;
}

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  const savedUser = localStorage.getItem('vocular_user');
  if (savedUser) {
    currentUser = JSON.parse(savedUser);
    showChatScreen();
    initializeSocket();
  }

  // Pre-fill Groq key indicator if already saved
  const savedKey = localStorage.getItem('vocular_groq_key');
  if (savedKey) {
    window.GROQ_API_KEY = savedKey;
    const placeholder = document.getElementById('groqKeyInput');
    if (placeholder) placeholder.placeholder = 'Groq key saved ✓';
  }

  if ('speechSynthesis' in window) {
    speechSynthesis.getVoices();
    speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
  }
});

// ========== AUTH FUNCTIONS ==========

async function sendVerificationCode() {
  const phone = document.getElementById('phoneInput').value.trim();
  const errorEl = document.getElementById('phoneError');
  const successEl = document.getElementById('phoneSuccess');
  const btn = document.getElementById('sendCodeBtn');
  const btnText = document.getElementById('sendCodeText');

  errorEl.classList.remove('show');
  successEl.classList.remove('show');

  if (!phone || !/^\+?\d{10,15}$/.test(phone)) {
    errorEl.textContent = 'Please enter a valid phone number (with country code)';
    errorEl.classList.add('show');
    return;
  }

  btn.disabled = true;
  btnText.textContent = 'Sending...';

  try {
    const response = await axios.post(`${API_URL}/api/send-verification`, { phone });

    if (response.data.success) {
      successEl.textContent = `Code sent! Check your SMS. (Demo: ${response.data.code})`;
      successEl.classList.add('show');
      document.getElementById('codeInput').value = response.data.code;
      setTimeout(() => {
        document.getElementById('phoneStep').classList.add('hidden');
        document.getElementById('codeStep').classList.remove('hidden');
      }, 1500);
    }
  } catch (error) {
    errorEl.textContent = error.response?.data?.error || 'Failed to send code';
    errorEl.classList.add('show');
  } finally {
    btn.disabled = false;
    btnText.textContent = 'Send Verification Code';
  }
}

async function verifyCode() {
  const phone = document.getElementById('phoneInput').value.trim();
  const code = document.getElementById('codeInput').value.trim();
  const errorEl = document.getElementById('codeError');
  const btn = document.getElementById('verifyCodeBtn');
  const btnText = document.getElementById('verifyCodeText');

  errorEl.classList.remove('show');

  if (!code || code.length !== 6) {
    errorEl.textContent = 'Please enter the 6-digit code';
    errorEl.classList.add('show');
    return;
  }

  btn.disabled = true;
  btnText.textContent = 'Verifying...';

  try {
    const response = await axios.post(`${API_URL}/api/verify-code`, { phone, code });

    if (response.data.success) {
      if (response.data.isNewUser) {
        document.getElementById('codeStep').classList.add('hidden');
        document.getElementById('profileStep').classList.remove('hidden');
      } else {
        currentUser = response.data.user;
        localStorage.setItem('vocular_user', JSON.stringify(currentUser));
        showChatScreen();
        initializeSocket();
      }
    }
  } catch (error) {
    errorEl.textContent = error.response?.data?.error || 'Verification failed';
    errorEl.classList.add('show');
  } finally {
    btn.disabled = false;
    btnText.textContent = 'Verify Code';
  }
}

async function completeProfile() {
  const phone = document.getElementById('phoneInput').value.trim();
  const name = document.getElementById('nameInput').value.trim();
  const language = document.getElementById('languageSelect').value;
  const errorEl = document.getElementById('profileError');
  const btnText = document.getElementById('profileBtnText');

  errorEl.classList.remove('show');

  if (!name) {
    errorEl.textContent = 'Please enter your name';
    errorEl.classList.add('show');
    return;
  }

  btnText.textContent = 'Setting up...';

  try {
    const response = await axios.post(`${API_URL}/api/complete-profile`, { phone, name, language });

    if (response.data.success) {
      currentUser = response.data.user;
      localStorage.setItem('vocular_user', JSON.stringify(currentUser));
      showChatScreen();
      initializeSocket();
    }
  } catch (error) {
    errorEl.textContent = error.response?.data?.error || 'Profile setup failed';
    errorEl.classList.add('show');
    btnText.textContent = 'Complete Setup';
  }
}

function backToPhone() {
  document.getElementById('codeStep').classList.add('hidden');
  document.getElementById('phoneStep').classList.remove('hidden');
}

function logout() {
  if (confirm('Are you sure you want to logout?')) {
    localStorage.removeItem('vocular_user');
    stopUsersRefresh();
    if (socket) socket.disconnect();
    location.reload();
  }
}

// ========== GROQ KEY SETTINGS ==========

function saveGroqKey() {
  const input = document.getElementById('groqKeyInput');
  const key = input.value.trim();
  if (!key) return;
  localStorage.setItem('vocular_groq_key', key);
  window.GROQ_API_KEY = key;
  input.value = '';
  input.placeholder = 'Groq key saved ✓';
  setTimeout(() => {
    input.placeholder = 'Paste Groq API key here...';
  }, 2500);
}

// ========== UI FUNCTIONS ==========

function showChatScreen() {
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('chatScreen').classList.add('active');
  document.getElementById('userName').textContent = currentUser.name;
  document.getElementById('userPhone').textContent = currentUser.phone;
  document.getElementById('userLang').textContent = LANG_NAMES[currentUser.language] || currentUser.language;
  document.getElementById('userAvatar').textContent = currentUser.name.charAt(0).toUpperCase();
  loadAvailableUsers();
  startUsersRefresh();
}

function getInitials(name) {
  return name.split(' ').map(n => n.charAt(0)).join('').substring(0, 2).toUpperCase();
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  const diff = now - date;
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return Math.floor(diff / 60000) + 'm ago';
  if (diff < 86400000) return date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  if (diff < 604800000) return date.toLocaleDateString('en-US', { weekday: 'short' });
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function getAvatarColor(name) {
  const colors = [
    'linear-gradient(135deg, #667eea 0%, #764ba2 100%)',
    'linear-gradient(135deg, #f093fb 0%, #f5576c 100%)',
    'linear-gradient(135deg, #4facfe 0%, #00f2fe 100%)',
    'linear-gradient(135deg, #43e97b 0%, #38f9d7 100%)',
    'linear-gradient(135deg, #fa709a 0%, #fee140 100%)',
    'linear-gradient(135deg, #30cfd0 0%, #330867 100%)',
    'linear-gradient(135deg, #a8edea 0%, #fed6e3 100%)',
    'linear-gradient(135deg, #ff9a9e 0%, #fecfef 100%)'
  ];
  const hash = name.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return colors[hash % colors.length];
}

// ========== SOCKET FUNCTIONS ==========

function initializeSocket() {
  socket = io(API_URL);

  socket.on('connect', () => {
    console.log('Connected to server');
    socket.emit('user:register', { phone: currentUser.phone });
  });

  socket.on('user:registered', (data) => {
    console.log('User registered:', data);
    loadAvailableUsers();
    loadChatList();
  });

  socket.on('room:created', (data) => {
    console.log('Room created:', data);
    openChatRoom(data.room);
  });

  socket.on('room:list', (data) => {
    renderChatList(data.rooms);
  });

  socket.on('message:received', async (data) => {
    console.log('Message received:', data);
    const { message, needsTranslation } = data;

    if (currentRoom === message.roomId) {
      let translatedContent = message.content;

      if (needsTranslation) {
        // Show "translating..." placeholder immediately
        appendMessage(message, null, false, true);

        if (message.type === 'text') {
          translatedContent = await translateText(
            message.content,
            message.originalLanguage,
            currentUser.language
          );
        } else if (message.type === 'voice' && message.transcript) {
          translatedContent = await translateText(
            message.transcript,
            message.originalLanguage,
            currentUser.language
          );
        }

        // Replace the placeholder with the real translated message
        const placeholder = document.getElementById(`msg-placeholder-${message.id}`);
        if (placeholder) placeholder.remove();
        appendMessage(message, translatedContent, needsTranslation, false);
      } else {
        appendMessage(message, translatedContent, needsTranslation, false);
      }
    }

    if (message.sender !== currentUser.phone) {
      playNotification();
    }

    loadChatList();
  });

  socket.on('typing:status', (data) => {
    if (currentRoom === data.roomId && data.phone !== currentUser.phone) {
      const typingEl = document.querySelector('.typing-indicator');
      if (typingEl) {
        if (data.isTyping) {
          typingEl.textContent = 'typing...';
          typingEl.classList.add('show');
        } else {
          typingEl.classList.remove('show');
        }
      }
    }
  });

  socket.on('user:status', (data) => {
    updateUserStatus(data.phone, data.status, data.lastSeen);
  });

  socket.on('disconnect', () => {
    console.log('Disconnected from server');
  });
}

function startUsersRefresh() {
  stopUsersRefresh();
  usersRefreshTimer = setInterval(() => {
    loadAvailableUsers();
  }, 5000);
}

function stopUsersRefresh() {
  if (usersRefreshTimer) {
    clearInterval(usersRefreshTimer);
    usersRefreshTimer = null;
  }
}

function loadChatList() {
  if (socket) {
    socket.emit('room:list', { phone: currentUser.phone });
  }
}

async function loadAvailableUsers() {
  if (!currentUser) return;

  try {
    const response = await axios.get(`${API_URL}/api/users`);
    availableUsers = response.data.users || [];
  } catch (error) {
    console.error('Failed to load users:', error);
    availableUsers = [];
  }

  renderAvailableUsers();
}

function renderAvailableUsers() {
  const selectEl = document.getElementById('chatUserSelect');
  const hintEl = document.getElementById('chatUserHint');
  if (!selectEl) return;

  const previousValue = selectEl.value;
  const options = ['<option value="">Select a registered user...</option>'];

  availableUsers.forEach((user) => {
    const isCurrentUser = user.phone === currentUser.phone;
    const suffix = isCurrentUser ? ' (You)' : '';
    const disabledAttr = isCurrentUser ? ' disabled' : '';
    options.push(
      `<option value="${escapeHTML(user.phone)}"${disabledAttr}>${escapeHTML(user.name)} (${escapeHTML(user.phone)})${suffix}</option>`
    );
  });

  selectEl.innerHTML = options.join('');

  if (availableUsers.some((user) => user.phone === previousValue)) {
    selectEl.value = previousValue;
  }

  if (hintEl) {
    hintEl.textContent = availableUsers.length
      ? `Showing ${availableUsers.length} registered account${availableUsers.length === 1 ? '' : 's'}. Your number is marked as You.`
      : 'No registered users found yet. You can still enter a phone number manually.';
  }
}

function renderChatList(rooms) {
  const listEl = document.getElementById('chatList');

  if (!rooms || rooms.length === 0) {
    listEl.innerHTML = `
      <div class="empty-chats">
        <div class="empty-icon">💬</div>
        <p>No conversations yet</p>
        <p style="font-size: 12px; margin-top: 8px;">Enter a phone number above to start chatting</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = rooms.map(room => {
    const lastMsg = room.lastMessage;
    const lastMsgText = lastMsg
      ? (lastMsg.type === 'voice' ? '🎤 Voice message' : escapeHTML(lastMsg.content.substring(0, 40)))
      : 'No messages yet';
    const lastMsgTime = lastMsg ? formatTime(lastMsg.timestamp) : '';

    return `
      <div class="chat-item ${currentRoom === room.id ? 'active' : ''}" onclick="startChatWithRoom('${room.id}', '${room.participant.phone}')">
        <div class="contact-avatar" style="background: ${getAvatarColor(room.participant.name)}">
          ${getInitials(room.participant.name)}
          <div class="status-indicator ${room.participant.status === 'online' ? '' : 'offline'}"></div>
        </div>
        <div class="chat-item-content">
          <div class="chat-item-top">
            <span class="contact-name">${escapeHTML(room.participant.name)}</span>
            <span class="last-msg-time">${lastMsgTime}</span>
          </div>
          <p class="contact-phone">${escapeHTML(room.participant.phone || '')}</p>
          <p class="last-msg">${lastMsgText}</p>
        </div>
      </div>
    `;
  }).join('');
}

function updateUserStatus(phone, status, lastSeen) {
  if (currentRoomData && currentRoomData.participant.phone === phone) {
    const statusEl = document.querySelector('.chat-contact-status');
    if (statusEl) {
      statusEl.textContent = status === 'online' ? 'Online' : `Last seen ${formatTime(lastSeen)}`;
    }
    const headerIndicator = document.querySelector('.chat-header .status-indicator');
    if (headerIndicator) {
      headerIndicator.classList.toggle('offline', status !== 'online');
    }
  }
}

// ========== CHAT FUNCTIONS ==========

function startNewChat() {
  const selectEl = document.getElementById('chatUserSelect');
  const phone = selectEl?.value.trim();

  if (!phone) {
    alert('Please select a user to chat with');
    return;
  }

  if (selectEl) {
    selectEl.value = '';
  }

  createRoomWithPhone(phone);
}

function startNewChatByPhone() {
  const phoneInput = document.getElementById('newChatPhone');
  const phone = phoneInput.value.trim();

  if (!phone || !/^\+?\d{10,15}$/.test(phone)) {
    alert('Please enter a valid phone number with country code');
    return;
  }

  phoneInput.value = '';

  createRoomWithPhone(phone);
}

function createRoomWithPhone(phone) {
  if (!socket || !socket.connected) {
    alert('Chat connection is not ready yet. Please wait a moment and try again.');
    return;
  }

  if (phone === currentUser.phone) {
    alert('You cannot chat with yourself');
    return;
  }

  if (socket) {
    socket.emit('room:create', {
      phone: currentUser.phone,
      participantPhone: phone
    });
  }
}

// FIX: no longer emits room:create (which caused a duplicate room open).
// Instead emits room:open which just re-joins and fetches the existing room.
function startChatWithRoom(roomId, participantPhone) {
  currentRoom = roomId;

  if (socket) {
    socket.emit('room:open', {
      roomId,
      phone: currentUser.phone,
      participantPhone
    });
  }

  if (window.innerWidth <= 768) {
    document.getElementById('sidebar').classList.remove('show');
    document.getElementById('mainChat').classList.add('show');
  }
}

function openChatRoom(room) {
  currentRoom = room.id;
  currentRoomData = room;

  const mainChat = document.getElementById('mainChat');
  const participant = room.participant || { name: 'Unknown', phone: '', language: 'en', status: 'offline' };

  mainChat.innerHTML = `
    <div class="chat-header">
      <button class="back-btn" onclick="backToChats()">←</button>
      <div class="chat-contact-info">
        <div class="contact-avatar" style="background: ${getAvatarColor(participant.name)}">
          ${getInitials(participant.name)}
          <div class="status-indicator ${participant.status === 'online' ? '' : 'offline'}"></div>
        </div>
        <div class="chat-contact-details">
          <h2>${escapeHTML(participant.name)}</h2>
          <p class="chat-contact-phone">${escapeHTML(participant.phone || '')}</p>
          <p class="chat-contact-status">${participant.status === 'online' ? 'Online' : `Last seen ${formatTime(participant.lastSeen || Date.now())}`}</p>
          <p class="typing-indicator">typing...</p>
        </div>
      </div>
    </div>

    <div class="messages-area" id="messagesArea"></div>

    <div class="input-area">
      <button class="input-btn" onclick="toggleVoiceRecording()" id="voiceBtn" title="Hold to record voice">
        🎤
      </button>
      <span class="recording-timer hidden" id="recordingTimer">0:00</span>
      <input type="text" class="message-input" id="messageInput" placeholder="Type a message..." onkeypress="handleKeyPress(event)" oninput="handleTyping()" />
      <button class="input-btn send-btn" onclick="sendMessage()" id="sendBtn">
        ➤
      </button>
    </div>
  `;

  if (room.messages && room.messages.length > 0) {
    room.messages.forEach(async msg => {
      let translatedContent = msg.content;
      const needsTranslation = currentUser.language !== msg.originalLanguage;

      if (needsTranslation && msg.type === 'text') {
        translatedContent = await translateText(msg.content, msg.originalLanguage, currentUser.language);
      } else if (needsTranslation && msg.type === 'voice' && msg.transcript) {
        translatedContent = await translateText(msg.transcript, msg.originalLanguage, currentUser.language);
      }

      appendMessage(msg, translatedContent, needsTranslation, false);
    });
  }

  setTimeout(() => {
    document.getElementById('messageInput')?.focus();
  }, 100);

  loadChatList();
}

function backToChats() {
  document.getElementById('sidebar').classList.add('show');
  document.getElementById('mainChat').classList.remove('show');
}

function handleKeyPress(event) {
  if (event.key === 'Enter') sendMessage();
}

function handleTyping() {
  if (socket && currentRoom) {
    socket.emit('typing:start', { roomId: currentRoom, phone: currentUser.phone });
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      socket.emit('typing:stop', { roomId: currentRoom, phone: currentUser.phone });
    }, 1000);
  }
}

function sendMessage() {
  const input = document.getElementById('messageInput');
  const text = input.value.trim();
  if (!text || !socket || !currentRoom) return;

  const message = {
    sender: currentUser.phone,
    type: 'text',
    content: text,
    originalLanguage: currentUser.language
  };

  socket.emit('message:send', { roomId: currentRoom, message });
  input.value = '';
  socket.emit('typing:stop', { roomId: currentRoom, phone: currentUser.phone });
}

// FIX: added isPlaceholder param; added XSS escaping; voice play button
// now passes translatedContent and originalLanguage so TTS works.
function appendMessage(message, translatedContent, showTranslation, isPlaceholder) {
  const messagesArea = document.getElementById('messagesArea');
  if (!messagesArea) return;

  const isSent = message.sender === currentUser.phone;
  const messageEl = document.createElement('div');
  messageEl.className = `message ${isSent ? 'sent' : 'received'}`;

  if (isPlaceholder) {
    messageEl.id = `msg-placeholder-${message.id}`;
    messageEl.innerHTML = `
      <div class="message-bubble">
        <div class="message-text translating-placeholder">Translating...</div>
      </div>
    `;
    messagesArea.appendChild(messageEl);
    messagesArea.scrollTop = messagesArea.scrollHeight;
    return;
  }

  if (message.type === 'voice') {
    const transcriptText = message.transcript || '';
    const displayText = showTranslation && translatedContent
      ? translatedContent
      : (transcriptText || 'Voice message');

    // Safely encode values for inline onclick attribute
    const safeUrl = encodeURIComponent(message.content);
    const safeTranslated = encodeURIComponent(translatedContent || transcriptText);
    const safeLang = encodeURIComponent(message.originalLanguage || 'en');

    messageEl.innerHTML = `
      <div class="message-bubble">
        <div class="voice-note">
          <button class="play-voice-btn"
            onclick="playVoiceMessage(decodeURIComponent('${safeUrl}'), decodeURIComponent('${safeTranslated}'), decodeURIComponent('${safeLang}'))">
            ▶
          </button>
          <span class="voice-duration">${escapeHTML(displayText)}</span>
        </div>
        ${showTranslation && translatedContent && translatedContent !== transcriptText
          ? `<div class="message-translation">📝 Original: ${escapeHTML(transcriptText)}</div>`
          : ''}
        <div class="message-time">${formatTime(message.timestamp)}</div>
      </div>
    `;
  } else {
    messageEl.innerHTML = `
      <div class="message-bubble">
        <div class="message-text">${escapeHTML(message.content)}</div>
        ${showTranslation && translatedContent && translatedContent !== message.content
          ? `<div class="message-translation">📝 ${escapeHTML(translatedContent)}</div>`
          : ''}
        <div class="message-time">${formatTime(message.timestamp)}</div>
      </div>
    `;
  }

  messagesArea.appendChild(messageEl);
  messagesArea.scrollTop = messagesArea.scrollHeight;
}

// ========== VOICE RECORDING ==========

async function toggleVoiceRecording() {
  if (isRecording) {
    stopVoiceRecording();
  } else {
    await startVoiceRecording();
  }
}

async function startVoiceRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audioChunks = [];
    recordingSeconds = 0;

    const mime = getBestMime();
    mediaRecorder = new MediaRecorder(stream, { mimeType: mime });

    mediaRecorder.ondataavailable = e => {
      if (e.data.size > 0) audioChunks.push(e.data);
    };
    mediaRecorder.onstop = processVoiceMessage;
    mediaRecorder.start(100);
    isRecording = true;

    const voiceBtn = document.getElementById('voiceBtn');
    const timerEl = document.getElementById('recordingTimer');
    voiceBtn.classList.add('recording');
    voiceBtn.textContent = '⏹';
    timerEl.classList.remove('hidden');

    // Recording duration timer
    recordingTimer = setInterval(() => {
      recordingSeconds++;
      const mins = Math.floor(recordingSeconds / 60);
      const secs = recordingSeconds % 60;
      timerEl.textContent = `${mins}:${secs.toString().padStart(2, '0')}`;
    }, 1000);

  } catch (error) {
    console.error('Microphone error:', error);
    alert('Could not access microphone. Please allow microphone access.');
  }
}

function stopVoiceRecording() {
  if (mediaRecorder) {
    mediaRecorder.stop();
    mediaRecorder.stream.getTracks().forEach(t => t.stop());
    isRecording = false;
    clearInterval(recordingTimer);

    const voiceBtn = document.getElementById('voiceBtn');
    const timerEl = document.getElementById('recordingTimer');
    voiceBtn.classList.remove('recording');
    voiceBtn.textContent = '🎤';
    timerEl.classList.add('hidden');
    timerEl.textContent = '0:00';
  }
}

function getBestMime() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', ''];
  return types.find(t => !t || MediaRecorder.isTypeSupported(t)) || '';
}

async function processVoiceMessage() {
  const mime = getBestMime() || 'audio/webm';
  const blob = new Blob(audioChunks, { type: mime });

  const sendBtn = document.getElementById('sendBtn');
  const originalContent = sendBtn.innerHTML;
  sendBtn.innerHTML = '<div class="spinner"></div>';
  sendBtn.disabled = true;

  try {
    const formData = new FormData();
    formData.append('audio', blob, `voice-${Date.now()}.webm`);
    const uploadResponse = await axios.post(`${API_URL}/api/upload-voice`, formData);
    const fileUrl = uploadResponse.data.fileUrl;

    const transcript = await transcribeGroq(blob);

    const message = {
      sender: currentUser.phone,
      type: 'voice',
      content: fileUrl,
      originalLanguage: currentUser.language,
      transcript: transcript
    };

    if (socket && currentRoom) {
      socket.emit('message:send', { roomId: currentRoom, message });
    }
  } catch (error) {
    console.error('Voice message error:', error);
    alert('Failed to send voice message. Check your Groq API key in settings.');
  } finally {
    sendBtn.innerHTML = originalContent;
    sendBtn.disabled = false;
  }
}

// FIX (core bug): if the recipient's language differs from the sender's,
// speak the translated text via TTS instead of playing the raw audio file.
function playVoiceMessage(url, translatedTextOrTranscript, originalLang) {
  const needsTTS = translatedTextOrTranscript
    && originalLang !== currentUser.language
    && 'speechSynthesis' in window;

  if (needsTTS) {
    speechSynthesis.cancel(); // stop any ongoing speech

    const utterance = new SpeechSynthesisUtterance(translatedTextOrTranscript);
    utterance.lang = TTS_LANG[currentUser.language] || currentUser.language;
    utterance.rate = 0.95;

    // Try to pick a voice that matches the target language
    const voices = speechSynthesis.getVoices();
    const targetLang = TTS_LANG[currentUser.language] || currentUser.language;
    const match = voices.find(v => v.lang === targetLang)
      || voices.find(v => v.lang.startsWith(targetLang.split('-')[0]));
    if (match) utterance.voice = match;

    speechSynthesis.speak(utterance);
  } else {
    // Same language — play the original audio file
    const audio = document.getElementById('audioPlayer');
    audio.src = API_URL + url;
    audio.play();
  }
}

// ========== TRANSLATION ==========

async function translateText(text, fromLang, toLang) {
  if (!text || fromLang === toLang) return text;

  try {
    const srcCode = MYMEMORY_CODES[fromLang] || fromLang;
    const tgtCode = MYMEMORY_CODES[toLang] || toLang;
    const langPair = `${srcCode}|${tgtCode}`;
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(langPair)}`;

    const response = await fetch(url);
    const data = await response.json();

    if (data.responseStatus === 200) {
      return data.responseData.translatedText || text;
    }

    // Fallback: return original with a note
    console.warn('Translation failed, status:', data.responseStatus, data.responseDetails);
    return `[Translation unavailable] ${text}`;
  } catch (error) {
    console.error('Translation error:', error);
    return `[Translation error] ${text}`;
  }
}

async function transcribeGroq(blob) {
  const key = localStorage.getItem('vocular_groq_key');

  if (!key) {
    console.warn('No Groq API key set. Enter it in the sidebar settings.');
    return '';
  }

  try {
    const ext = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('ogg') ? 'ogg' : 'webm';
    const file = new File([blob], `audio.${ext}`, { type: blob.type });

    const form = new FormData();
    form.append('file', file);
    form.append('model', 'whisper-large-v3-turbo');
    form.append('language', currentUser.language);
    form.append('response_format', 'json');

    const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${key}` },
      body: form
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      console.error('Groq transcription error:', err);
      throw new Error('Transcription failed');
    }

    const data = await res.json();
    return data.text?.trim() || '';
  } catch (error) {
    console.error('Transcription error:', error);
    return '';
  }
}

// ========== UTILITIES ==========

function playNotification() {
  const audio = document.getElementById('notificationSound');
  audio.play().catch(() => {});
}

window.addEventListener('resize', () => {
  if (window.innerWidth > 768) {
    document.getElementById('sidebar').classList.add('show');
    document.getElementById('mainChat').classList.remove('show');
  }
});
