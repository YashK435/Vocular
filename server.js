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
  maxHttpBufferSize: 10e6 // 10MB for voice notes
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

// File upload configuration
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    cb(null, Date.now() + '-' + Math.random().toString(36).substring(7) + path.extname(file.originalname));
  }
});

const upload = multer({ 
  storage: storage,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

// In-memory data stores (in production, use Redis or MongoDB)
const users = new Map(); // phone -> { phone, name, language, socketId, status, lastSeen }
const chatRooms = new Map(); // roomId -> { id, name, participants: [], messages: [] }
const verificationCodes = new Map(); // phone -> { code, expiresAt }
const phoneToSocket = new Map(); // phone -> socketId
const socketToPhone = new Map(); // socketId -> phone

// Twilio configuration (set your credentials as environment variables)
const twilioAccountSid = process.env.TWILIO_ACCOUNT_SID;
const twilioAuthToken = process.env.TWILIO_AUTH_TOKEN;
const twilioPhone = process.env.TWILIO_PHONE || '+1234567890';

let twilioClient = null;
if (twilioAccountSid && twilioAuthToken) {
  twilioClient = twilio(twilioAccountSid, twilioAuthToken);
}

// Generate 6-digit verification code
function generateCode() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

// API Routes
app.post('/api/send-verification', async (req, res) => {
  try {
    const { phone } = req.body;
    
    if (!phone || !/^\+?\d{10,15}$/.test(phone)) {
      return res.status(400).json({ error: 'Invalid phone number' });
    }

    const code = generateCode();
    const expiresAt = Date.now() + 10 * 60 * 1000; // 10 minutes

    verificationCodes.set(phone, { code, expiresAt });

    // Send SMS via Twilio (commented out for demo - uncomment in production)
    /*
    await twilioClient.messages.create({
      body: `Your Vocular verification code is: ${code}`,
      from: TWILIO_PHONE,
      to: phone
    });
    */

    // For demo purposes, log the code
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

    // Check if user exists
    const user = users.get(phone);
    const isNewUser = !user;

    res.json({ 
      success: true, 
      isNewUser,
      user: user ? {
        phone: user.phone,
        name: user.name,
        language: user.language
      } : null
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

    const user = {
      phone,
      name,
      language,
      status: 'offline',
      lastSeen: Date.now()
    };

    users.set(phone, user);

    res.json({ success: true, user });
  } catch (error) {
    console.error('Error completing profile:', error);
    res.status(500).json({ error: 'Failed to create profile' });
  }
});

app.post('/api/upload-voice', upload.single('audio'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const fileUrl = `/uploads/${req.file.filename}`;
    res.json({ success: true, fileUrl });
  } catch (error) {
    console.error('Error uploading file:', error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// Socket.IO connection handling
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  function findMessage(roomId, messageId) {
    const room = chatRooms.get(roomId);
    if (!room) return null;

    const message = room.messages.find(entry => entry.id === messageId);
    if (!message) return null;

    return { room, message };
  }

  socket.on('user:register', (data) => {
    const { phone } = data;
    const user = users.get(phone);
    
    if (user) {
      user.socketId = socket.id;
      user.status = 'online';
      user.lastSeen = Date.now();
      
      phoneToSocket.set(phone, socket.id);
      socketToPhone.set(socket.id, phone);
      
      // Send user data back
      socket.emit('user:registered', { user });
      
      // Notify all chat participants that user is online
      chatRooms.forEach((room) => {
        if (room.participants.includes(phone)) {
          room.participants.forEach(participantPhone => {
            if (participantPhone !== phone) {
              const participantSocketId = phoneToSocket.get(participantPhone);
              if (participantSocketId) {
                io.to(participantSocketId).emit('user:status', {
                  phone,
                  status: 'online'
                });
              }
            }
          });
        }
      });
      
      console.log(`User registered: ${phone} (${user.name})`);
    }
  });

  socket.on('room:create', (data) => {
    const { phone, participantPhone } = data;
    
    // Create room ID from sorted phone numbers for consistency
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
    
    // Get participant info
    const participant = users.get(participantPhone);
    
    socket.emit('room:created', {
      room: {
        id: room.id,
        participant: participant ? {
          phone: participant.phone,
          name: participant.name,
          language: participant.language,
          status: participant.status,
          lastSeen: participant.lastSeen
        } : null,
        messages: room.messages
      }
    });
    
    console.log(`Room created/joined: ${roomId}`);
  });

  socket.on('room:list', (data) => {
    const { phone } = data;
    const userRooms = [];
    
    chatRooms.forEach((room) => {
      if (room.participants.includes(phone)) {
        const otherPhone = room.participants.find(p => p !== phone);
        const otherUser = users.get(otherPhone);
        
        const lastMessage = room.messages.length > 0 
          ? room.messages[room.messages.length - 1] 
          : null;
        
        userRooms.push({
          id: room.id,
          participant: otherUser ? {
            phone: otherUser.phone,
            name: otherUser.name,
            language: otherUser.language,
            status: otherUser.status,
            lastSeen: otherUser.lastSeen
          } : { phone: otherPhone, name: otherPhone },
          lastMessage,
          unreadCount: 0 // Implement unread count logic if needed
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
      id: Date.now() + Math.random().toString(36).substring(7),
      roomId,
      sender: message.sender,
      type: message.type, // 'text' or 'voice'
      content: message.content,
      originalLanguage: message.originalLanguage,
      timestamp: Date.now(),
      transcript: message.transcript || '',
      translations: {} // Will store translations for each recipient
    };
    
    room.messages.push(messageData);
    
    // Send to all participants in the room
    room.participants.forEach(participantPhone => {
      const participantSocketId = phoneToSocket.get(participantPhone);
      const participant = users.get(participantPhone);
      
      if (participantSocketId && participant) {
        // Send message with translation if needed
        io.to(participantSocketId).emit('message:received', {
          message: messageData,
          needsTranslation: participant.language !== message.originalLanguage
        });
      }
    });
    
    console.log(`Message sent in room ${roomId}: ${message.type}`);
  });

  socket.on('message:cache-translation', (data) => {
    const { roomId, messageId, language, field, translatedText } = data;
    const result = findMessage(roomId, messageId);

    if (!result || !language || !translatedText) {
      return;
    }

    const { message } = result;
    const translationField = field === 'transcript' ? 'transcript' : 'text';

    if (!message.translations[language]) {
      message.translations[language] = {};
    }

    message.translations[language][translationField] = translatedText;
  });

  socket.on('typing:start', (data) => {
    const { roomId, phone } = data;
    const room = chatRooms.get(roomId);
    
    if (room) {
      room.participants.forEach(participantPhone => {
        if (participantPhone !== phone) {
          const participantSocketId = phoneToSocket.get(participantPhone);
          if (participantSocketId) {
            io.to(participantSocketId).emit('typing:status', {
              roomId,
              phone,
              isTyping: true
            });
          }
        }
      });
    }
  });

  socket.on('typing:stop', (data) => {
    const { roomId, phone } = data;
    const room = chatRooms.get(roomId);
    
    if (room) {
      room.participants.forEach(participantPhone => {
        if (participantPhone !== phone) {
          const participantSocketId = phoneToSocket.get(participantPhone);
          if (participantSocketId) {
            io.to(participantSocketId).emit('typing:status', {
              roomId,
              phone,
              isTyping: false
            });
          }
        }
      });
    }
  });

  socket.on('disconnect', () => {
    const phone = socketToPhone.get(socket.id);
    
    if (phone) {
      const user = users.get(phone);
      if (user) {
        user.status = 'offline';
        user.lastSeen = Date.now();
        
        // Notify all chat participants
        chatRooms.forEach((room) => {
          if (room.participants.includes(phone)) {
            room.participants.forEach(participantPhone => {
              if (participantPhone !== phone) {
                const participantSocketId = phoneToSocket.get(participantPhone);
                if (participantSocketId) {
                  io.to(participantSocketId).emit('user:status', {
                    phone,
                    status: 'offline',
                    lastSeen: user.lastSeen
                  });
                }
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
