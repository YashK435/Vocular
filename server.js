console.log('Starting server...');

const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const cors = require('cors');
const twilio = require('twilio');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = socketIO(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  },
  maxHttpBufferSize: 10e6
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static('.'));
app.use('/uploads', express.static('uploads'));

// Ensure uploads directory exists
if (!fs.existsSync('./uploads')) {
  fs.mkdirSync('./uploads');
}

const USERS_FILE = path.join(__dirname, 'users.json');

// File upload configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => {
    cb(null, Date.now() + '-' + Math.random().toString(36).substring(7) + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }
});

// In-memory data stores
const users = new Map();
const chatRooms = new Map();
const verificationCodes = new Map();
const phoneToSocket = new Map();
const socketToPhone = new Map();

// Twilio (optional — only used if env vars are set)
const twilioAccountSid = process.env.TWILIO_ACCOUNT_SID;
const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
const twilioPhone = process.env.TWILIO_PHONE || '+1234567890';

let twilioClient = null;
if (twilioAccountSid && twilioAuthToken) {
  twilioClient = twilio(twilioAccountSid, twilioAuthToken);
}

function generateCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

function loadUsersFromDisk() {
  if (!fs.existsSync(USERS_FILE)) {
    return;
  }

  try {
    const raw = fs.readFileSync(USERS_FILE, 'utf8');
    const parsedUsers = JSON.parse(raw);

    if (!Array.isArray(parsedUsers)) {
      return;
    }

    parsedUsers.forEach((user) => {
      if (user?.phone && user?.name && user?.language) {
        users.set(user.phone, {
          phone: user.phone,
          name: user.name,
          language: user.language,
          status: user.status || 'offline',
          lastSeen: user.lastSeen || Date.now()
        });
      }
    });
  } catch (error) {
    console.error('Error loading users from disk:', error);
  }
}

function saveUsersToDisk() {
  try {
    const serializedUsers = Array.from(users.values()).map((user) => ({
      phone: user.phone,
      name: user.name,
      language: user.language,
      status: user.status || 'offline',
      lastSeen: user.lastSeen || Date.now()
    }));

    fs.writeFileSync(USERS_FILE, JSON.stringify(serializedUsers, null, 2), 'utf8');
  } catch (error) {
    console.error('Error saving users to disk:', error);
  }
}

loadUsersFromDisk();

// ========== REST API ==========

app.post('/api/send-verification', async (req, res) => {
  try {
    const { phone } = req.body;

    if (!phone || !/^\+?\d{10,15}$/.test(phone)) {
      return res.status(400).json({ error: 'Invalid phone number' });
    }

    const code = generateCode();
    const expiresAt = Date.now() + 10 * 60 * 1000;
    verificationCodes.set(phone, { code, expiresAt });

    if (twilioClient) {
      await twilioClient.messages.create({
        body: `Your Vocular verification code is: ${code}`,
        from: twilioPhone,
        to: phone
      });
    }

    console.log(`Verification code for ${phone}: ${code}`);
    res.json({ success: true, message: 'Verification code sent', code }); // Remove 'code' in production
  } catch (error) {
    console.error('Error sending verification:', error);
    res.status(500).json({ error: 'Failed to send verification code' });
  }
});

app.post('/api/verify-code', (req, res) => {
  try {
    const { phone, code } = req.body;
    const storedData = verificationCodes.get(phone);

    if (!storedData) {
      return res.status(400).json({ error: 'No verification code found' });
    }
    if (Date.now() > storedData.expiresAt) {
      verificationCodes.delete(phone);
      return res.status(400).json({ error: 'Verification code expired' });
    }
    if (storedData.code !== code) {
      return res.status(400).json({ error: 'Invalid verification code' });
    }

    verificationCodes.delete(phone);
    const user = users.get(phone);
    const isNewUser = !user;

    res.json({
      success: true,
      isNewUser,
      user: user ? { phone: user.phone, name: user.name, language: user.language } : null
    });
  } catch (error) {
    console.error('Error verifying code:', error);
    res.status(500).json({ error: 'Verification failed' });
  }
});

app.post('/api/complete-profile', (req, res) => {
  try {
    const { phone, name, language } = req.body;

    if (!phone || !name || !language) {
      return res.status(400).json({ error: 'Missing required fields' });
    }

    const user = { phone, name, language, status: 'offline', lastSeen: Date.now() };
    users.set(phone, user);
    saveUsersToDisk();

    res.json({ success: true, user });
  } catch (error) {
    console.error('Error completing profile:', error);
    res.status(500).json({ error: 'Failed to create profile' });
  }
});

app.get('/api/users', (req, res) => {
  try {
    const allUsers = Array.from(users.values())
      .map((user) => ({
        phone: user.phone,
        name: user.name,
        language: user.language,
        status: user.status,
        lastSeen: user.lastSeen
      }))
      .sort((a, b) => a.name.localeCompare(b.name));

    res.json({ success: true, users: allUsers });
  } catch (error) {
    console.error('Error fetching users:', error);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

app.post('/api/upload-voice', upload.single('audio'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const fileUrl = `/uploads/${req.file.filename}`;
    res.json({ success: true, fileUrl });
  } catch (error) {
    console.error('Error uploading file:', error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// ========== SOCKET.IO ==========

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('user:register', (data) => {
    const { phone } = data;
    const user = users.get(phone);

    if (user) {
      user.socketId = socket.id;
      user.status = 'online';
      user.lastSeen = Date.now();
      phoneToSocket.set(phone, socket.id);
      socketToPhone.set(socket.id, phone);

      socket.emit('user:registered', { user });

      // Notify existing chat partners that this user is online
      chatRooms.forEach((room) => {
        if (room.participants.includes(phone)) {
          room.participants.forEach(participantPhone => {
            if (participantPhone !== phone) {
              const sid = phoneToSocket.get(participantPhone);
              if (sid) io.to(sid).emit('user:status', { phone, status: 'online' });
            }
          });
        }
      });

      console.log(`User registered: ${phone} (${user.name})`);
    }
  });

  // Create a brand-new room (used when starting a chat with a new contact)
  socket.on('room:create', (data) => {
    const { phone, participantPhone } = data;
    const roomId = [phone, participantPhone].sort().join('_');

    let room = chatRooms.get(roomId);

    if (!room) {
      room = {
        id: roomId,
        participants: [phone, participantPhone],
        messages: [],
        createdAt: Date.now()
      };
      chatRooms.set(roomId, room);
    }

    socket.join(roomId);

    const participant = users.get(participantPhone);

    socket.emit('room:created', {
      room: {
        id: room.id,
        participant: participant
          ? { phone: participant.phone, name: participant.name, language: participant.language, status: participant.status, lastSeen: participant.lastSeen }
          : { phone: participantPhone, name: participantPhone, language: 'en', status: 'offline' },
        messages: room.messages
      }
    });

    console.log(`Room created/joined: ${roomId}`);
  });

  // FIX: Open an existing room from the sidebar without creating a duplicate.
  // Called by startChatWithRoom() in app.js instead of room:create.
  socket.on('room:open', (data) => {
    const { roomId, phone, participantPhone } = data;
    let room = chatRooms.get(roomId);

    // If room doesn't exist yet (edge case), create it
    if (!room) {
      room = {
        id: roomId,
        participants: [phone, participantPhone].filter(Boolean),
        messages: [],
        createdAt: Date.now()
      };
      chatRooms.set(roomId, room);
    }

    socket.join(roomId);

    const otherPhone = room.participants.find(p => p !== phone) || participantPhone;
    const participant = users.get(otherPhone);

    socket.emit('room:created', {
      room: {
        id: room.id,
        participant: participant
          ? { phone: participant.phone, name: participant.name, language: participant.language, status: participant.status, lastSeen: participant.lastSeen }
          : { phone: otherPhone, name: otherPhone, language: 'en', status: 'offline' },
        messages: room.messages
      }
    });

    console.log(`Room opened: ${roomId}`);
  });

  socket.on('room:list', (data) => {
    const { phone } = data;
    const userRooms = [];

    chatRooms.forEach((room) => {
      if (room.participants.includes(phone)) {
        const otherPhone = room.participants.find(p => p !== phone);
        const otherUser = users.get(otherPhone);
        const lastMessage = room.messages.length > 0 ? room.messages[room.messages.length - 1] : null;

        userRooms.push({
          id: room.id,
          participant: otherUser
            ? { phone: otherUser.phone, name: otherUser.name, language: otherUser.language, status: otherUser.status, lastSeen: otherUser.lastSeen }
            : { phone: otherPhone, name: otherPhone },
          lastMessage,
          unreadCount: 0
        });
      }
    });

    socket.emit('room:list', { rooms: userRooms });
  });

  socket.on('message:send', async (data) => {
    const { roomId, message } = data;
    const room = chatRooms.get(roomId);

    if (!room) {
      socket.emit('error', { message: 'Room not found' });
      return;
    }

    const messageData = {
      id: Date.now() + '-' + Math.random().toString(36).substring(7),
      roomId,
      sender: message.sender,
      type: message.type,
      content: message.content,
      originalLanguage: message.originalLanguage,
      timestamp: Date.now(),
      transcript: message.transcript || '',
      translations: {}
    };

    room.messages.push(messageData);

    room.participants.forEach(participantPhone => {
      const participantSocketId = phoneToSocket.get(participantPhone);
      const participant = users.get(participantPhone);

      if (participantSocketId && participant) {
        io.to(participantSocketId).emit('message:received', {
          message: messageData,
          needsTranslation: participant.language !== message.originalLanguage
        });
      }
    });

    console.log(`Message sent in room ${roomId}: ${message.type}`);
  });

  socket.on('typing:start', (data) => {
    const { roomId, phone } = data;
    const room = chatRooms.get(roomId);
    if (!room) return;

    room.participants.forEach(participantPhone => {
      if (participantPhone !== phone) {
        const sid = phoneToSocket.get(participantPhone);
        if (sid) io.to(sid).emit('typing:status', { roomId, phone, isTyping: true });
      }
    });
  });

  socket.on('typing:stop', (data) => {
    const { roomId, phone } = data;
    const room = chatRooms.get(roomId);
    if (!room) return;

    room.participants.forEach(participantPhone => {
      if (participantPhone !== phone) {
        const sid = phoneToSocket.get(participantPhone);
        if (sid) io.to(sid).emit('typing:status', { roomId, phone, isTyping: false });
      }
    });
  });

  socket.on('disconnect', () => {
    const phone = socketToPhone.get(socket.id);

    if (phone) {
      const user = users.get(phone);
      if (user) {
        user.status = 'offline';
        user.lastSeen = Date.now();
        saveUsersToDisk();

        chatRooms.forEach((room) => {
          if (room.participants.includes(phone)) {
            room.participants.forEach(participantPhone => {
              if (participantPhone !== phone) {
                const sid = phoneToSocket.get(participantPhone);
                if (sid) io.to(sid).emit('user:status', { phone, status: 'offline', lastSeen: user.lastSeen });
              }
            });
          }
        });
      }

      phoneToSocket.delete(phone);
      socketToPhone.delete(socket.id);
    }

    console.log('Client disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`
╔═══════════════════════════════════════╗
║   Vocular Chat Server Running         ║
║   Port: ${PORT}                        ║
║   http://localhost:${PORT}             ║
╚═══════════════════════════════════════╝
  `);
});
