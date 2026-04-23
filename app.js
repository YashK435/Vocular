// Global state
let socket = null;
let currentUser = null;
let currentRoom = null;
let currentRoomData = null;
let isRecording = false;
let mediaRecorder = null;
let audioChunks = [];
let typingTimeout = null;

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

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  // Check if user is already logged in
  const savedUser = localStorage.getItem('vocular_user');
  if (savedUser) {
    currentUser = JSON.parse(savedUser);
    showChatScreen();
    initializeSocket();
  }
  
  // Load Groq API key
  const savedKey = localStorage.getItem('vocular_groq_key');
  if (savedKey) {
    window.GROQ_API_KEY = savedKey;
  }
  
  // Load TTS voices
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
      
      // Auto-fill the verification code for demo
      document.getElementById('codeInput').value = response.data.code;
      
      // Move to code verification step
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
        // New user - show profile setup
        document.getElementById('codeStep').classList.add('hidden');
        document.getElementById('profileStep').classList.remove('hidden');
      } else {
        // Existing user - log in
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
    const response = await axios.post(`${API_URL}/api/complete-profile`, {
      phone,
      name,
      language
    });
    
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
    if (socket) {
      socket.disconnect();
    }
    location.reload();
  }
}

// ========== UI FUNCTIONS ==========

function showChatScreen() {
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('chatScreen').classList.add('active');
  
  // Update user info in sidebar
  document.getElementById('userName').textContent = currentUser.name;
  document.getElementById('userLang').textContent = LANG_NAMES[currentUser.language] || currentUser.language;
  document.getElementById('userAvatar').textContent = currentUser.name.charAt(0).toUpperCase();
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

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setMobileChatVisibility() {
  if (window.innerWidth <= 768) {
    document.getElementById('sidebar').classList.remove('show');
    document.getElementById('mainChat').classList.add('show');
  }
}

function getMessageTranslation(message, field, language = currentUser?.language) {
  if (!message?.translations || !language) return '';

  const translation = message.translations[language];
  if (!translation) return '';

  return field === 'transcript' ? (translation.transcript || '') : (translation.text || '');
}

function cacheMessageTranslation(message, field, translatedText, language = currentUser?.language) {
  if (!message || !translatedText || !language) return;

  if (!message.translations) {
    message.translations = {};
  }

  if (!message.translations[language]) {
    message.translations[language] = {};
  }

  const cacheField = field === 'transcript' ? 'transcript' : 'text';
  message.translations[language][cacheField] = translatedText;

  if (socket) {
    socket.emit('message:cache-translation', {
      roomId: message.roomId,
      messageId: message.id,
      language,
      field: cacheField,
      translatedText
    });
  }
}

async function getTranslatedMessageValue(message, field) {
  const sourceText = field === 'transcript' ? message.transcript : message.content;
  if (!sourceText || !currentUser || message.originalLanguage === currentUser.language) {
    return sourceText || '';
  }

  const cached = getMessageTranslation(message, field);
  if (cached) {
    return cached;
  }

  const translated = await translateText(
    sourceText,
    message.originalLanguage,
    currentUser.language
  );

  if (translated && translated !== sourceText) {
    cacheMessageTranslation(message, field, translated);
  }

  return translated || sourceText;
}

async function buildRenderedMessage(message) {
  const needsTranslation = Boolean(currentUser && currentUser.language !== message.originalLanguage);
  const rendered = {
    message,
    needsTranslation,
    originalText: message.content || '',
    translatedText: message.content || '',
    originalTranscript: message.transcript || '',
    translatedTranscript: message.transcript || ''
  };

  if (!needsTranslation) {
    return rendered;
  }

  if (message.type === 'voice' && message.transcript) {
    rendered.translatedTranscript = await getTranslatedMessageValue(message, 'transcript');
    return rendered;
  }

  if (message.type === 'text') {
    rendered.translatedText = await getTranslatedMessageValue(message, 'text');
  }

  return rendered;
}

async function renderRoomMessages(messages) {
  const messagesArea = document.getElementById('messagesArea');
  if (!messagesArea) return;
  const roomId = currentRoom;

  messagesArea.innerHTML = '';

  const orderedMessages = [...(messages || [])].sort((a, b) => {
    if (a.timestamp === b.timestamp) {
      return String(a.id).localeCompare(String(b.id));
    }
    return a.timestamp - b.timestamp;
  });

  const renderedMessages = await Promise.all(orderedMessages.map(buildRenderedMessage));
  if (currentRoom !== roomId) return;
  renderedMessages.forEach(renderedMessage => appendMessage(renderedMessage));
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
    
    const { message } = data;
    
    // Add message to current room if open
    if (currentRoom === message.roomId) {
      appendMessage(await buildRenderedMessage(message));
    }
    
    // Play notification sound
    if (message.sender !== currentUser.phone) {
      playNotification();
    }
    
    // Update chat list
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
    console.log('User status update:', data);
    updateUserStatus(data.phone, data.status, data.lastSeen);
  });
  
  socket.on('disconnect', () => {
    console.log('Disconnected from server');
  });
}

function loadChatList() {
  if (socket) {
    socket.emit('room:list', { phone: currentUser.phone });
  }
}

function renderChatList(rooms) {
  const listEl = document.getElementById('chatList');
  const sortedRooms = [...(rooms || [])].sort((a, b) => {
    const aTime = a.lastMessage?.timestamp || 0;
    const bTime = b.lastMessage?.timestamp || 0;
    return bTime - aTime;
  });
  
  if (!sortedRooms.length) {
    listEl.innerHTML = `
      <div class="empty-chats">
        <div class="empty-icon">💬</div>
        <p>No conversations yet</p>
        <p style="font-size: 12px; margin-top: 8px;">Enter a phone number above to start chatting</p>
      </div>
    `;
    return;
  }
  
  listEl.innerHTML = sortedRooms.map(room => {
    const lastMsg = room.lastMessage;
    const lastMsgText = lastMsg 
      ? (lastMsg.type === 'voice' ? '🎤 Voice message' : lastMsg.content.substring(0, 40))
      : 'No messages yet';
    const lastMsgTime = lastMsg ? formatTime(lastMsg.timestamp) : '';
    
    return `
      <div class="chat-item ${currentRoom === room.id ? 'active' : ''}" data-phone="${room.participant.phone}" onclick="startChatWithRoom('${room.id}', '${room.participant.phone}')">
        <div class="contact-avatar" style="background: ${getAvatarColor(room.participant.name)}">
          ${getInitials(room.participant.name)}
          <div class="status-indicator ${room.participant.status === 'online' ? '' : 'offline'}"></div>
        </div>
        <div class="chat-item-content">
          <div class="chat-item-top">
            <span class="contact-name">${room.participant.name}</span>
            <span class="last-msg-time">${lastMsgTime}</span>
          </div>
          <p class="last-msg">${lastMsgText}</p>
        </div>
      </div>
    `;
  }).join('');
}

function updateUserStatus(phone, status, lastSeen) {
  // Update in chat list
  const chatItems = document.querySelectorAll('.chat-item');
  chatItems.forEach(item => {
    if (item.getAttribute('data-phone') === phone) {
      const indicator = item.querySelector('.status-indicator');
      if (indicator) {
        if (status === 'online') {
          indicator.classList.remove('offline');
        } else {
          indicator.classList.add('offline');
        }
      }
    }
  });
  
  // Update in current chat header
  if (currentRoomData && currentRoomData.participant.phone === phone) {
    const statusEl = document.querySelector('.chat-contact-status');
    if (statusEl) {
      statusEl.textContent = status === 'online' ? 'Online' : `Last seen ${formatTime(lastSeen)}`;
    }
    
    const headerIndicator = document.querySelector('.chat-header .status-indicator');
    if (headerIndicator) {
      if (status === 'online') {
        headerIndicator.classList.remove('offline');
      } else {
        headerIndicator.classList.add('offline');
      }
    }
  }
}

// ========== CHAT FUNCTIONS ==========

function startNewChat() {
  const phoneInput = document.getElementById('newChatPhone');
  const phone = phoneInput.value.trim();
  
  if (!phone || !/^\+?\d{10,15}$/.test(phone)) {
    alert('Please enter a valid phone number with country code');
    return;
  }
  
  if (phone === currentUser.phone) {
    alert('You cannot chat with yourself');
    return;
  }
  
  phoneInput.value = '';
  
  if (socket) {
    socket.emit('room:create', {
      phone: currentUser.phone,
      participantPhone: phone
    });
  }
}

function startChatWithRoom(roomId, participantPhone) {
  currentRoom = roomId;
  
  if (socket) {
    socket.emit('room:create', {
      phone: currentUser.phone,
      participantPhone: participantPhone
    });
  }
  
  setMobileChatVisibility();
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
          <h2>${participant.name}</h2>
          <p class="chat-contact-status">${participant.status === 'online' ? 'Online' : `Last seen ${formatTime(participant.lastSeen || Date.now())}`}</p>
          <p class="typing-indicator">typing...</p>
        </div>
      </div>
    </div>
    
    <div class="messages-area" id="messagesArea"></div>
    
    <div class="input-area">
      <button class="input-btn" onclick="toggleVoiceRecording()" id="voiceBtn">
        🎤
      </button>
      <input type="text" class="message-input" id="messageInput" placeholder="Type a message..." onkeypress="handleKeyPress(event)" oninput="handleTyping()" />
      <button class="input-btn send-btn" onclick="sendMessage()" id="sendBtn">
        ➤
      </button>
    </div>
  `;
  
  setMobileChatVisibility();
  renderRoomMessages(room.messages);
  
  // Focus input
  setTimeout(() => {
    document.getElementById('messageInput')?.focus();
  }, 100);
  
  // Update chat list active state
  loadChatList();
}

function backToChats() {
  document.getElementById('sidebar').classList.add('show');
  document.getElementById('mainChat').classList.remove('show');
}

function handleKeyPress(event) {
  if (event.key === 'Enter') {
    sendMessage();
  }
}

function handleTyping() {
  if (socket && currentRoom) {
    socket.emit('typing:start', {
      roomId: currentRoom,
      phone: currentUser.phone
    });
    
    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      socket.emit('typing:stop', {
        roomId: currentRoom,
        phone: currentUser.phone
      });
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
  
  socket.emit('message:send', {
    roomId: currentRoom,
    message
  });
  
  input.value = '';
  
  // Stop typing indicator
  socket.emit('typing:stop', {
    roomId: currentRoom,
    phone: currentUser.phone
  });
}

function appendMessage(renderedMessage) {
  const messagesArea = document.getElementById('messagesArea');
  if (!messagesArea) return;
 
  const {
    message,
    needsTranslation,
    originalText,
    translatedText,
    originalTranscript,
    translatedTranscript
  } = renderedMessage;
  const isSent = message.sender === currentUser.phone;
  const messageEl = document.createElement('div');
  messageEl.className = `message ${isSent ? 'sent' : 'received'}`;
  messageEl.dataset.messageId = message.id;

  const hasTranslatedText = needsTranslation && translatedText && translatedText !== originalText;
  const hasTranslatedTranscript = needsTranslation && translatedTranscript && translatedTranscript !== originalTranscript;
  
  if (message.type === 'voice') {
    const summaryText = hasTranslatedTranscript ? translatedTranscript : (originalTranscript || 'Voice message');
    const transcriptSummaryLabel = originalTranscript ? 'Show transcribed message' : 'Show message details';
    messageEl.innerHTML = `
      <div class="message-bubble">
        <div class="voice-note">
          <button class="play-voice-btn" onclick="playVoiceMessage('${message.content}')">
            ▶
          </button>
          <div class="voice-copy">
            <div class="voice-title">Voice note</div>
            <div class="voice-summary${hasTranslatedTranscript ? '' : ' hidden'}" data-role="voice-summary-translated">${escapeHtml(summaryText)}</div>
            <div class="voice-summary${hasTranslatedTranscript ? ' hidden' : ''}" data-role="voice-summary-original">${escapeHtml(originalTranscript || 'Voice message')}</div>
          </div>
        </div>
        ${hasTranslatedTranscript ? `
          <div class="message-toggle-row">
            <button class="message-toggle-btn" type="button" onclick="toggleVoiceTranslation('${message.id}')">See original</button>
          </div>
        ` : ''}
        <div class="message-text voice-translation-text${hasTranslatedTranscript ? '' : ' hidden'}" data-role="voice-translated">${escapeHtml(translatedTranscript)}</div>
        <details class="voice-transcript-dropdown"${hasTranslatedTranscript ? '' : ' open'}>
          <summary>${transcriptSummaryLabel}</summary>
          <div class="message-translation voice-transcript-text" data-role="voice-original">${escapeHtml(originalTranscript || 'No transcript available')}</div>
        </details>
        <div class="message-time">${formatTime(message.timestamp)}</div>
      </div>
    `;
  } else {
    messageEl.innerHTML = `
      <div class="message-bubble">
        <div class="message-text" data-role="text-primary">${escapeHtml(hasTranslatedText ? translatedText : originalText)}</div>
        ${hasTranslatedText ? `
          <div class="message-text hidden" data-role="text-original">${escapeHtml(originalText)}</div>
          <div class="message-toggle-row">
            <button class="message-toggle-btn" type="button" onclick="toggleOriginalText('${message.id}')">See original</button>
          </div>
        ` : ''}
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
    
    const mime = getBestMime();
    mediaRecorder = new MediaRecorder(stream, { mimeType: mime });
    
    mediaRecorder.ondataavailable = e => {
      if (e.data.size > 0) audioChunks.push(e.data);
    };
    
    mediaRecorder.onstop = processVoiceMessage;
    
    mediaRecorder.start(100);
    isRecording = true;
    
    const voiceBtn = document.getElementById('voiceBtn');
    voiceBtn.classList.add('recording');
    voiceBtn.textContent = '⏹';
    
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
    
    const voiceBtn = document.getElementById('voiceBtn');
    voiceBtn.classList.remove('recording');
    voiceBtn.textContent = '🎤';
  }
}

function getBestMime() {
  const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', ''];
  return types.find(t => !t || MediaRecorder.isTypeSupported(t)) || '';
}

async function processVoiceMessage() {
  const mime = getBestMime() || 'audio/webm';
  const blob = new Blob(audioChunks, { type: mime });
  
  // Show loading state
  const sendBtn = document.getElementById('sendBtn');
  const originalContent = sendBtn.innerHTML;
  sendBtn.innerHTML = '<div class="spinner"></div>';
  sendBtn.disabled = true;
  
  try {
    // Upload voice file
    const formData = new FormData();
    formData.append('audio', blob, `voice-${Date.now()}.webm`);
    
    const uploadResponse = await axios.post(`${API_URL}/api/upload-voice`, formData);
    const fileUrl = uploadResponse.data.fileUrl;
    
    // Transcribe with Groq
    const transcript = await transcribeGroq(blob);
    
    // Send voice message
    const message = {
      sender: currentUser.phone,
      type: 'voice',
      content: fileUrl,
      originalLanguage: currentUser.language,
      transcript: transcript
    };
    
    if (socket && currentRoom) {
      socket.emit('message:send', {
        roomId: currentRoom,
        message
      });
    }

    setMobileChatVisibility();
    
  } catch (error) {
    console.error('Voice message error:', error);
    alert('Failed to send voice message');
  } finally {
    sendBtn.innerHTML = originalContent;
    sendBtn.disabled = false;
  }
}

function toggleOriginalText(messageId) {
  const messageEl = document.querySelector(`.message[data-message-id="${messageId}"]`);
  if (!messageEl) return;

  const primaryText = messageEl.querySelector('[data-role="text-primary"]');
  const originalText = messageEl.querySelector('[data-role="text-original"]');
  const toggleBtn = messageEl.querySelector('.message-toggle-btn');

  if (!primaryText || !originalText || !toggleBtn) return;

  const showingOriginal = !originalText.classList.contains('hidden');
  originalText.classList.toggle('hidden', showingOriginal);
  primaryText.classList.toggle('hidden', !showingOriginal);
  toggleBtn.textContent = showingOriginal ? 'See original' : 'See translation';
}

function toggleVoiceTranslation(messageId) {
  const messageEl = document.querySelector(`.message[data-message-id="${messageId}"]`);
  if (!messageEl) return;

  const translatedText = messageEl.querySelector('[data-role="voice-translated"]');
  const translatedSummary = messageEl.querySelector('[data-role="voice-summary-translated"]');
  const originalSummary = messageEl.querySelector('[data-role="voice-summary-original"]');
  const toggleBtn = messageEl.querySelector('.message-toggle-btn');

  if (!translatedText || !toggleBtn) return;

  const showingTranslation = !translatedText.classList.contains('hidden');
  translatedText.classList.toggle('hidden', showingTranslation);
  translatedSummary?.classList.toggle('hidden', showingTranslation);
  originalSummary?.classList.toggle('hidden', !showingTranslation);
  toggleBtn.textContent = showingTranslation ? 'See translation' : 'See original';
}

async function playVoiceMessage(url) {
  const audio = document.getElementById('audioPlayer');
  audio.src = API_URL + url;
  audio.play();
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
    
    return text;
  } catch (error) {
    console.error('Translation error:', error);
    return text;
  }
}

async function transcribeGroq(blob) {
  const key = localStorage.getItem('vocular_groq_key');
  
  if (!key) {
    // Fallback: return empty string, user needs to set API key
    console.warn('No Groq API key set');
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
  audio.play().catch(() => {
    // Ignore if autoplay is blocked
  });
}

// Mobile back button
window.addEventListener('resize', () => {
  if (window.innerWidth > 768) {
    document.getElementById('sidebar').classList.add('show');
    document.getElementById('mainChat').classList.remove('show');
  }
});
