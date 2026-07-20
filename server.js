require('dotenv').config();

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const { createId } = require('@paralleldrive/cuid2');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const FIFTEEN_MINUTES = 15 * 60 * 1000;
const PORT = Number(process.env.PORT || 3000);

const app = express();
fs.mkdirSync(DATA_DIR, { recursive: true });

let db = loadDb();

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    return { users: [], pendingAuths: [], boards: [], sessions: [] };
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}

function saveDb() {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function publicUser(user) {
  return { id: user.id, username: user.username, email: user.email };
}

function now() {
  return Date.now();
}

function cleanupPendingAuths() {
  const before = db.pendingAuths.length;
  db.pendingAuths = db.pendingAuths.filter((auth) => auth.expiresAt > now());
  if (db.pendingAuths.length !== before) saveDb();
}

setInterval(cleanupPendingAuths, 60 * 1000).unref();
cleanupPendingAuths();

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(session({
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', maxAge: 7 * 24 * 60 * 60 * 1000 },
}));
app.use(express.static(path.join(__dirname, 'public')));

function requireAuth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Login required.' });
  const user = db.users.find((candidate) => candidate.id === req.session.userId);
  if (!user) return res.status(401).json({ error: 'Login required.' });
  req.user = user;
  next();
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function normalizeUsername(username) {
  return String(username || '').trim();
}

function boardPermission(board, userId) {
  if (board.ownerId === userId) return 'owner';
  const share = board.userShares.find((entry) => entry.userId === userId);
  return share ? share.permission : null;
}

function canEdit(board, userId) {
  return ['owner', 'editor'].includes(boardPermission(board, userId));
}

function accessibleBoard(req, res, next) {
  const board = db.boards.find((candidate) => candidate.id === req.params.boardId);
  if (!board) return res.status(404).json({ error: 'Board not found.' });
  const perm = req.session.userId ? boardPermission(board, req.session.userId) : null;
  const token = req.query.share || req.get('x-share-token');
  const linkPermission = token && board.shareLinks[token] ? board.shareLinks[token] : null;
  if (!perm && !linkPermission) return res.status(403).json({ error: 'No access to this board.' });
  req.board = board;
  req.permission = perm || linkPermission;
  next();
}

function requireBoardEditor(req, res, next) {
  const token = req.query.share || req.get('x-share-token');
  const linkPermission = token && req.board.shareLinks[token] ? req.board.shareLinks[token] : null;
  if ((req.user && canEdit(req.board, req.user.id)) || linkPermission === 'editor') return next();
  return res.status(403).json({ error: 'Editor access required.' });
}

async function sendConfirmationEmail(email, username, code) {
  if (!process.env.RESEND_API_KEY) {
    console.log(`[dev email] Confirmation code for ${email}: ${code}`);
    return;
  }
  const { Resend } = require('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);
  await resend.emails.send({
    from: process.env.RESEND_FROM || 'FinePlanner <onboarding@resend.dev>',
    to: email,
    subject: 'Confirm your FinePlanner account',
    html: `<p>Hi ${username},</p><p>Your confirmation code is <strong>${code}</strong>.</p><p>It expires in 15 minutes.</p>`,
  });
}

app.post('/api/register', async (req, res) => {
  cleanupPendingAuths();
  const username = normalizeUsername(req.body.username);
  const email = normalizeEmail(req.body.email);
  const password = String(req.body.password || '');
  if (username.length < 3 || password.length < 8 || !email.includes('@')) {
    return res.status(400).json({ error: 'Use a valid email, username with 3+ characters, and password with 8+ characters.' });
  }
  if (db.users.some((user) => user.username.toLowerCase() === username.toLowerCase() || user.email === email)) {
    return res.status(409).json({ error: 'That username or email is already registered.' });
  }
  db.pendingAuths = db.pendingAuths.filter((auth) => auth.email !== email && auth.username.toLowerCase() !== username.toLowerCase());
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const passwordHash = await bcrypt.hash(password, 12);
  db.pendingAuths.push({ id: createId(), username, email, passwordHash, codeHash: await bcrypt.hash(code, 10), expiresAt: now() + FIFTEEN_MINUTES, createdAt: now() });
  saveDb();
  await sendConfirmationEmail(email, username, code);
  res.json({ message: 'Confirmation code sent. It expires in 15 minutes.', devCode: process.env.RESEND_API_KEY ? undefined : code });
});

app.post('/api/confirm', async (req, res) => {
  cleanupPendingAuths();
  const email = normalizeEmail(req.body.email);
  const code = String(req.body.code || '').trim();
  const pending = db.pendingAuths.find((auth) => auth.email === email);
  if (!pending) return res.status(400).json({ error: 'No active pending registration. Please register again.' });
  if (!(await bcrypt.compare(code, pending.codeHash))) return res.status(400).json({ error: 'Invalid confirmation code.' });
  const user = { id: createId(), username: pending.username, email: pending.email, passwordHash: pending.passwordHash, createdAt: now() };
  db.users.push(user);
  db.pendingAuths = db.pendingAuths.filter((auth) => auth.id !== pending.id);
  saveDb();
  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
});

app.post('/api/login', async (req, res) => {
  const login = String(req.body.login || '').trim().toLowerCase();
  const user = db.users.find((candidate) => candidate.email === login || candidate.username.toLowerCase() === login);
  if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.passwordHash))) return res.status(401).json({ error: 'Invalid credentials.' });
  req.session.userId = user.id;
  res.json({ user: publicUser(user) });
});

app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user) }));

function defaultBoard(ownerId, name) {
  const palette = [{ id: createId(), name: 'Blue', color: '#60a5fa' }, { id: createId(), name: 'Green', color: '#34d399' }, { id: createId(), name: 'Amber', color: '#fbbf24' }];
  const tags = [{ id: createId(), name: 'Frontend', color: '#8b5cf6' }, { id: createId(), name: 'Bug', color: '#ef4444' }];
  return {
    id: createId(), ownerId, name, createdAt: now(), updatedAt: now(), colors: palette, tags, shareLinks: {}, userShares: [],
    lists: ['Feature', 'In Progress', 'Complete'].map((title) => ({ id: createId(), title, colorId: null, tagIds: [], cards: [] })),
  };
}

app.get('/api/boards', requireAuth, (req, res) => res.json({ boards: db.boards.filter((board) => boardPermission(board, req.user.id)).map((board) => ({ id: board.id, name: board.name, permission: boardPermission(board, req.user.id) })) }));
app.post('/api/boards', requireAuth, (req, res) => {
  const board = defaultBoard(req.user.id, String(req.body.name || 'Untitled board').trim() || 'Untitled board');
  db.boards.push(board); saveDb(); res.json({ board });
});
app.get('/api/boards/:boardId', accessibleBoard, (req, res) => res.json({ board: req.board, permission: req.permission }));
app.patch('/api/boards/:boardId', accessibleBoard, requireBoardEditor, (req, res) => { req.board.name = String(req.body.name || req.board.name).trim(); req.board.updatedAt = now(); saveDb(); res.json({ board: req.board }); });

app.post('/api/boards/:boardId/lists', accessibleBoard, requireBoardEditor, (req, res) => {
  const title = String(req.body.title || `List ${req.board.lists.length + 1}`).trim();
  req.board.lists.push({ id: createId(), title, colorId: null, tagIds: [], cards: [] }); req.board.updatedAt = now(); saveDb(); res.json({ board: req.board });
});
app.patch('/api/boards/:boardId/lists/:listId', accessibleBoard, requireBoardEditor, (req, res) => {
  const list = req.board.lists.find((candidate) => candidate.id === req.params.listId); if (!list) return res.status(404).json({ error: 'List not found.' });
  if ('title' in req.body) list.title = String(req.body.title).trim() || list.title;
  if ('colorId' in req.body) list.colorId = req.body.colorId || null;
  if ('tagIds' in req.body) list.tagIds = Array.isArray(req.body.tagIds) ? req.body.tagIds : [];
  req.board.updatedAt = now(); saveDb(); res.json({ board: req.board });
});
app.post('/api/boards/:boardId/lists/:listId/cards', accessibleBoard, requireBoardEditor, (req, res) => {
  const list = req.board.lists.find((candidate) => candidate.id === req.params.listId); if (!list) return res.status(404).json({ error: 'List not found.' });
  const card = { id: createId(), title: String(req.body.title || '').trim(), colorId: list.colorId, tagIds: [...list.tagIds], createdAt: now() };
  if (!card.title) return res.status(400).json({ error: 'Card title required.' });
  list.cards.push(card); req.board.updatedAt = now(); saveDb(); res.json({ board: req.board });
});
app.patch('/api/boards/:boardId/cards/:cardId', accessibleBoard, requireBoardEditor, (req, res) => {
  const list = req.board.lists.find((candidate) => candidate.cards.some((card) => card.id === req.params.cardId)); const card = list && list.cards.find((candidate) => candidate.id === req.params.cardId);
  if (!card) return res.status(404).json({ error: 'Card not found.' });
  if ('title' in req.body) card.title = String(req.body.title).trim() || card.title;
  if ('colorId' in req.body) card.colorId = req.body.colorId || null;
  if ('tagIds' in req.body) card.tagIds = Array.isArray(req.body.tagIds) ? req.body.tagIds : [];
  req.board.updatedAt = now(); saveDb(); res.json({ board: req.board });
});
app.post('/api/boards/:boardId/cards/:cardId/move', accessibleBoard, requireBoardEditor, (req, res) => {
  let moved; req.board.lists.forEach((list) => { const index = list.cards.findIndex((card) => card.id === req.params.cardId); if (index >= 0) [moved] = list.cards.splice(index, 1); });
  const target = req.board.lists.find((list) => list.id === req.body.listId); if (!moved || !target) return res.status(404).json({ error: 'Card or target list not found.' });
  target.cards.splice(Math.max(0, Number(req.body.index) || 0), 0, moved); req.board.updatedAt = now(); saveDb(); res.json({ board: req.board });
});

app.post('/api/boards/:boardId/tags', accessibleBoard, requireBoardEditor, (req, res) => { req.board.tags.push({ id: createId(), name: String(req.body.name || 'Tag').trim(), color: req.body.color || '#94a3b8' }); saveDb(); res.json({ board: req.board }); });
app.post('/api/boards/:boardId/colors', accessibleBoard, requireBoardEditor, (req, res) => { req.board.colors.push({ id: createId(), name: String(req.body.name || 'Color').trim(), color: req.body.color || '#94a3b8' }); saveDb(); res.json({ board: req.board }); });
app.delete('/api/boards/:boardId/tags/:tagId', accessibleBoard, requireBoardEditor, (req, res) => { req.board.tags = req.board.tags.filter((tag) => tag.id !== req.params.tagId); req.board.lists.forEach((l) => { l.tagIds = l.tagIds.filter((id) => id !== req.params.tagId); l.cards.forEach((c) => c.tagIds = c.tagIds.filter((id) => id !== req.params.tagId)); }); saveDb(); res.json({ board: req.board }); });

app.post('/api/boards/:boardId/share-link', accessibleBoard, requireBoardEditor, (req, res) => { const token = createId(); req.board.shareLinks[token] = req.body.permission === 'view' ? 'view' : 'editor'; saveDb(); res.json({ token, url: `/board/${req.board.id}?share=${token}`, board: req.board }); });
app.post('/api/boards/:boardId/share-user', accessibleBoard, requireBoardEditor, (req, res) => { const lookup = String(req.body.lookup || '').trim().toLowerCase(); const user = db.users.find((u) => u.email === lookup || u.username.toLowerCase() === lookup); if (!user) return res.status(404).json({ error: 'User not found.' }); req.board.userShares = req.board.userShares.filter((s) => s.userId !== user.id); req.board.userShares.push({ userId: user.id, permission: req.body.permission === 'view' ? 'view' : 'editor' }); saveDb(); res.json({ board: req.board }); });
app.patch('/api/boards/:boardId/share-user/:userId', accessibleBoard, requireBoardEditor, (req, res) => { const share = req.board.userShares.find((s) => s.userId === req.params.userId); if (!share) return res.status(404).json({ error: 'Share not found.' }); share.permission = req.body.permission === 'view' ? 'view' : 'editor'; saveDb(); res.json({ board: req.board }); });
app.delete('/api/boards/:boardId/share-user/:userId', accessibleBoard, requireBoardEditor, (req, res) => { req.board.userShares = req.board.userShares.filter((s) => s.userId !== req.params.userId); saveDb(); res.json({ board: req.board }); });

app.get('/api/users/lookup', requireAuth, (req, res) => { const q = String(req.query.q || '').toLowerCase(); res.json({ users: db.users.filter((u) => u.email.includes(q) || u.username.toLowerCase().includes(q)).slice(0, 10).map(publicUser) }); });
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => console.log(`FinePlanner running at http://localhost:${PORT}`));
