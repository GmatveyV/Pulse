'use strict';
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcrypt');
const Database = require('better-sqlite3');
const multer = require('multer');
const sharp = require('sharp');
const nodemailer = require('nodemailer');
const { WebSocketServer, WebSocket } = require('ws');

const ROOT = __dirname;
const DATA_DIR = path.resolve(process.env.DATA_DIR || (process.env.NODE_ENV === 'production' && fs.existsSync('/data') ? '/data' : path.join(ROOT, 'data')));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'krug.sqlite'));
const journalMode = process.env.SQLITE_JOURNAL_MODE || (DATA_DIR === '/data' ? 'DELETE' : 'WAL');
if (!['DELETE', 'WAL'].includes(journalMode)) throw new Error('SQLITE_JOURNAL_MODE может быть только DELETE или WAL.');
db.pragma(`journal_mode = ${journalMode}`);
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
 email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
 bio TEXT NOT NULL DEFAULT '', avatar TEXT, hidden INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS email_codes (
 email TEXT PRIMARY KEY COLLATE NOCASE, code_hash TEXT NOT NULL, name TEXT NOT NULL,
 username TEXT NOT NULL, password_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
 sent_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, ip TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS friends (
 id INTEGER PRIMARY KEY, from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(from_user,to_user)
);
CREATE TABLE IF NOT EXISTS groups (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 avatar TEXT, visibility TEXT NOT NULL DEFAULT 'open' CHECK(visibility IN ('open','closed')),
 owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS group_members (
 group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner','admin','member')),
 joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(group_id,user_id)
);
CREATE TABLE IF NOT EXISTS group_invites (
 id INTEGER PRIMARY KEY, group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
 from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(group_id,to_user)
);
CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY, sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 recipient_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
 group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,
 body TEXT NOT NULL DEFAULT '', attachment TEXT, kind TEXT NOT NULL DEFAULT 'text',
 call_id TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, read_at TEXT,
 CHECK((recipient_id IS NOT NULL AND group_id IS NULL) OR (recipient_id IS NULL AND group_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS message_reads (
 message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(message_id,user_id)
);
CREATE TABLE IF NOT EXISTS notifications (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 type TEXT NOT NULL, ref_id TEXT NOT NULL, text TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, read_at TEXT
);
CREATE TABLE IF NOT EXISTS stories (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 body TEXT NOT NULL DEFAULT '', media TEXT, kind TEXT NOT NULL DEFAULT 'text',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS story_views (
 story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 viewed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(story_id,user_id)
);
CREATE TABLE IF NOT EXISTS story_likes (
 story_id INTEGER NOT NULL REFERENCES stories(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(story_id,user_id)
);
CREATE TABLE IF NOT EXISTS calls (
 id TEXT PRIMARY KEY, from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('audio','video')), status TEXT NOT NULL,
 started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, ended_at TEXT, duration INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS feed_tabs (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(user_id,title)
);
CREATE TABLE IF NOT EXISTS feed_sources (
 id INTEGER PRIMARY KEY, tab_id INTEGER NOT NULL REFERENCES feed_tabs(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('reddit','vk')), source TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(tab_id,kind,source)
);
CREATE TABLE IF NOT EXISTS user_settings (
 user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 dm_policy TEXT NOT NULL DEFAULT 'friends' CHECK(dm_policy IN ('friends','none')),
 story_visibility TEXT NOT NULL DEFAULT 'friends' CHECK(story_visibility IN ('friends','public')),
 notify_messages INTEGER NOT NULL DEFAULT 1, notify_social INTEGER NOT NULL DEFAULT 1,
 sound_enabled INTEGER NOT NULL DEFAULT 1, quiet_enabled INTEGER NOT NULL DEFAULT 0,
 quiet_start TEXT NOT NULL DEFAULT '22:00', quiet_end TEXT NOT NULL DEFAULT '08:00',
 onboarding_completed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS user_interests (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 interest TEXT NOT NULL, PRIMARY KEY(user_id,interest)
);
CREATE TABLE IF NOT EXISTS group_interests (
 group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
 interest TEXT NOT NULL, PRIMARY KEY(group_id,interest)
);
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 body TEXT NOT NULL DEFAULT '', media TEXT,
 visibility TEXT NOT NULL DEFAULT 'friends' CHECK(visibility IN ('public','friends','private')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS post_reactions (
 post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(post_id,user_id)
);
CREATE TABLE IF NOT EXISTS post_comments (
 id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS saved_posts (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id,post_id)
);
CREATE TABLE IF NOT EXISTS blocks (
 blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(blocker_id,blocked_id),
 CHECK(blocker_id<>blocked_id)
);
CREATE TABLE IF NOT EXISTS reports (
 id INTEGER PRIMARY KEY, reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 target_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
 post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
 reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','reviewed','closed')),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK((target_user_id IS NOT NULL) OR (post_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS messages_direct_idx ON messages(sender_id,recipient_id,created_at);
CREATE INDEX IF NOT EXISTS messages_inbox_idx ON messages(recipient_id,read_at,created_at);
CREATE INDEX IF NOT EXISTS messages_group_idx ON messages(group_id,created_at);
CREATE INDEX IF NOT EXISTS stories_expiry_idx ON stories(expires_at);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications(user_id,read_at);
CREATE INDEX IF NOT EXISTS friends_recipient_idx ON friends(to_user,status,from_user);
CREATE INDEX IF NOT EXISTS posts_feed_idx ON posts(visibility,created_at DESC);
CREATE INDEX IF NOT EXISTS post_comments_post_idx ON post_comments(post_id,id DESC);
CREATE INDEX IF NOT EXISTS reports_queue_idx ON reports(status,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS users_name_unique ON users(name COLLATE NOCASE);
`);
db.prepare(`INSERT OR IGNORE INTO user_settings(user_id,onboarding_completed)
 SELECT id,1 FROM users`).run();

class SQLiteSessionStore extends session.Store {
 get(sid, cb) {
  try { const row = db.prepare('SELECT data,expires FROM sessions WHERE sid=?').get(sid); if (!row) return cb(null, null); if (row.expires < Date.now()) { db.prepare('DELETE FROM sessions WHERE sid=?').run(sid); return cb(null, null); } cb(null, JSON.parse(row.data)); } catch (e) { cb(e); }
 }
 set(sid, value, cb = () => {}) {
  try { const expires = value.cookie?.expires ? +new Date(value.cookie.expires) : Date.now() + (value.cookie?.maxAge || 86400000); db.prepare('INSERT INTO sessions(sid,data,expires) VALUES(?,?,?) ON CONFLICT(sid) DO UPDATE SET data=excluded.data,expires=excluded.expires').run(sid, JSON.stringify(value), expires); cb(); } catch (e) { cb(e); }
 }
 destroy(sid, cb = () => {}) { try { db.prepare('DELETE FROM sessions WHERE sid=?').run(sid); cb(); } catch (e) { cb(e); } }
 touch(sid, value, cb = () => {}) { this.set(sid, value, cb); }
}

const app = express();
const server = http.createServer(app);
app.disable('x-powered-by');
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);
function requestOrigin(req) {
 if (process.env.BASE_URL) { try { return new URL(process.env.BASE_URL).origin; } catch {} }
 const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
 const protocol = forwarded || (req.socket?.encrypted ? 'https' : 'http');
 return `${protocol}://${req.headers.host || ''}`;
}
function isAllowedOrigin(origin, req) {
 if (!origin) return false;
 try { return new URL(origin).origin === requestOrigin(req); } catch { return false; }
}
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-change-me-before-launch-please';
if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || SESSION_SECRET.length < 32)) throw new Error('В production задайте SESSION_SECRET длиной не менее 32 символов.');
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(session({
 name: 'krug.sid', secret: SESSION_SECRET,
 resave: false, saveUninitialized: false, store: new SQLiteSessionStore(),
 cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 86400000 }
}));
app.use((req, res, next) => {
 res.setHeader('X-Content-Type-Options', 'nosniff');
 res.setHeader('X-Frame-Options', 'DENY');
 res.setHeader('Referrer-Policy', 'same-origin');
 res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self)');
 res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; media-src 'self' blob:; connect-src 'self' ws: wss:");
 if (req.path.startsWith('/api/')) res.setHeader('Cache-Control', 'no-store');
 if (process.env.NODE_ENV === 'production' && req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
 next();
});
app.use((req, res, next) => {
 if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
 if (req.get('sec-fetch-site') === 'cross-site' || (req.get('origin') && !isAllowedOrigin(req.get('origin'), req))) return res.status(403).json({ error: 'Запрос отклонён.' });
 next();
});
app.use(express.static(path.join(ROOT, 'public'), {
 index: 'index.html', maxAge: process.env.NODE_ENV === 'production' ? '5m' : 0,
 setHeaders(res, filePath) { if (path.basename(filePath) === 'index.html') res.setHeader('Cache-Control', 'no-cache'); }
}));
app.get('/healthz', (req, res) => res.status(200).json({ ok: true }));

const live = new Map();
const activeCalls = new Map();
const callTimers = new Map();
const emailLimiter = new Map();
const ipLimiter = new Map();
const feedCache = new Map();
const interestMap = {
 'программ': ['Программирование', 'programming', 'technology'], 'код': ['Программирование', 'programming', 'technology'], 'разработ': ['Программирование', 'programming', 'technology'], 'айти': ['Технологии', 'technology', 'technology'],
 'игр': ['Игры', 'gaming', 'technology'], 'геймер': ['Игры', 'gaming', 'technology'], 'кино': ['Кино', 'movies', 'entertainment'], 'фильм': ['Кино', 'movies', 'entertainment'], 'музык': ['Музыка', 'Music', 'entertainment'], 'фото': ['Фотография', 'photography', 'entertainment'], 'путеше': ['Путешествия', 'travel', 'travel'], 'книг': ['Книги', 'books', 'entertainment'], 'спорт': ['Спорт', 'sports', 'sports'], 'дизайн': ['Дизайн', 'design', 'technology'], 'искусств': ['Искусство', 'Art', 'entertainment'], 'наук': ['Наука', 'science', 'science'], 'кулин': ['Кулинария', 'Cooking', 'food'], 'животн': ['Животные', 'AnimalsBeingBros', 'animals']
};
const interestFeedMap = {
 'Технологии':{reddit:'technology'},'Игры':{reddit:'gaming'},'Музыка':{reddit:'Music'},'Кино':{reddit:'movies'},'Спорт':{reddit:'sports'},'Искусство':{reddit:'Art'},'Дизайн':{reddit:'design'},'Наука':{reddit:'science'},'Книги':{reddit:'books'},'Путешествия':{reddit:'travel'},'Фотография':{reddit:'photography'},'Кулинария':{reddit:'Cooking'}
};
const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const safe = (v, max = 1000) => String(v ?? '').trim().slice(0, max);
const publicUser = (u, hidden = false) => ({ id: u.id, name: u.name, username: u.username, avatar: u.avatar, bio: hidden ? '' : u.bio, hidden: !!u.hidden });
const isFriend = (a, b) => !!db.prepare("SELECT 1 FROM friends WHERE status='accepted' AND ((from_user=? AND to_user=?) OR (from_user=? AND to_user=?))").get(a, b, b, a);
const friendStatus = (a, b) => {
 const row = db.prepare('SELECT from_user,status FROM friends WHERE (from_user=? AND to_user=?) OR (from_user=? AND to_user=?) ORDER BY id DESC LIMIT 1').get(a, b, b, a);
 if (!row || row.status === 'declined') return 'none'; if (row.status === 'accepted') return 'friends'; return row.from_user === a ? 'outgoing' : 'incoming';
};
const isBlocked = (a, b) => !!db.prepare('SELECT 1 FROM blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)').get(a, b, b, a);
const INTEREST_OPTIONS = ['Технологии','Игры','Музыка','Кино','Спорт','Искусство','Дизайн','Наука','Книги','Путешествия','Фотография','Кулинария'];
const settingsFor = userId => {
 db.prepare('INSERT OR IGNORE INTO user_settings(user_id) VALUES(?)').run(userId);
 return db.prepare('SELECT * FROM user_settings WHERE user_id=?').get(userId);
};
const userInterests = userId => db.prepare('SELECT interest FROM user_interests WHERE user_id=? ORDER BY interest').all(userId).map(x => x.interest);
const settingsDto = userId => {
 const s = settingsFor(userId);
 return { dmPolicy:s.dm_policy, storyVisibility:s.story_visibility, notifyMessages:!!s.notify_messages, notifySocial:!!s.notify_social, soundEnabled:!!s.sound_enabled, quietEnabled:!!s.quiet_enabled, quietStart:s.quiet_start, quietEnd:s.quiet_end, onboardingCompleted:!!s.onboarding_completed, interests:userInterests(userId) };
};
const canViewPost = (post, viewer) => {
 if (!post || isBlocked(viewer, post.user_id)) return false;
 if (post.user_id === viewer) return true;
 const owner = db.prepare('SELECT hidden FROM users WHERE id=?').get(post.user_id), friend = isFriend(viewer, post.user_id);
 if (!owner || (owner.hidden && !friend)) return false;
 return post.visibility === 'public' || (post.visibility === 'friends' && friend);
};
const canViewStory = (story, viewer) => {
 if (!story || isBlocked(viewer, story.user_id)) return false;
 if (story.user_id === viewer) return true;
 const owner = db.prepare('SELECT hidden FROM users WHERE id=?').get(story.user_id), friend = isFriend(viewer, story.user_id);
 if (!owner || (owner.hidden && !friend)) return false;
 return friend || settingsFor(story.user_id).story_visibility === 'public';
};
const notify = (userId, type, refId, text) => {
 const pref = settingsFor(userId), category = ['message','group_message','missed_call'].includes(type) ? 'notify_messages' : 'notify_social';
 if (!pref[category]) return;
 return db.prepare('INSERT INTO notifications(user_id,type,ref_id,text) VALUES(?,?,?,?)').run(userId, type, String(refId), safe(text, 300));
};
const requireAuth = (req, res, next) => req.session.userId ? next() : res.status(401).json({ error: 'Войдите в аккаунт, чтобы продолжить.' });
const requireFriendOrPublic = (viewer, target) => !isBlocked(viewer, target.id) && (!target.hidden || viewer === target.id || isFriend(viewer, target.id));
const rateLimit = (map, key, max, period) => {
 const now = Date.now();
 if (!map.has(key) && map.size >= 10000) {
  for (const [oldKey, timestamps] of map) if (!timestamps.length || now - timestamps[timestamps.length - 1] > 60 * 60 * 1000) map.delete(oldKey);
  if (map.size >= 10000) return false;
 }
 const arr = (map.get(key) || []).filter(t => now - t < period);
 if (arr.length >= max) { map.set(key, arr); return false; }
 arr.push(now); map.set(key, arr); return true;
};
const usernameFrom = (value) => {
 let base = safe(value, 40).toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 17) || 'user';
 if (base.length < 3) base = (base + 'user').slice(0, 3);
 let candidate = base, i = 2; while (db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE').get(candidate)) candidate = `${base.slice(0, 17)}${i++}`;
 return candidate;
};

async function sendCode(email, code) {
 if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
  const port = Number(process.env.SMTP_PORT || 465);
  const transport = nodemailer.createTransport({ host: process.env.SMTP_HOST, port, secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465, auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } });
  await transport.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: email, subject: 'Код подтверждения · Pulse', text: `Ваш код подтверждения: ${code}\nОн действует 10 минут. Никому не сообщайте его.` });
 } else if (process.env.NODE_ENV === 'production') throw new Error('Не настроена отправка писем. Обратитесь к администратору.');
 else console.log(`[Pulse] Код для ${email}: ${code}`);
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 }, fileFilter: (req, file, cb) => /^image\/(jpeg|png|webp)$/.test(file.mimetype) ? cb(null, true) : cb(Object.assign(new Error('Поддерживаются только JPG, PNG и WebP.'), { status: 400 })) });
async function saveImage(file, kind) {
 if (!file) return null;
 if (kind === 'avatar' && file.size > 5 * 1024 * 1024) throw Object.assign(new Error('Фото профиля должно быть не больше 5 МБ.'), { status: 400 });
 let img;
 try { img = sharp(file.buffer, { failOn: 'error' }); const meta = await img.metadata(); if (!['jpeg', 'png', 'webp'].includes(meta.format)) throw new Error('unsupported'); }
 catch { throw Object.assign(new Error('Не удалось прочитать изображение. Выберите JPG, PNG или WebP.'), { status: 400 }); }
 const filename = `${kind}-${crypto.randomUUID()}.webp`;
 await sharp(file.buffer).rotate().resize(kind === 'avatar' ? { width: 512, height: 512, fit: 'cover' } : { width: 1920, height: 1920, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(path.join(UPLOAD_DIR, filename));
 return `/media/${filename}`;
}

// A protected media route makes story photos follow the same friend rules as story data.
app.get('/media/:file', requireAuth, (req, res) => {
 const filename = path.basename(req.params.file);
 if (filename !== req.params.file || !/^(avatar|story|group|post)-[a-f0-9-]+\.webp$/.test(filename)) return res.sendStatus(404);
 const filePath = path.join(UPLOAD_DIR, filename);
 if (!fs.existsSync(filePath)) return res.sendStatus(404);
 if (filename.startsWith('story-')) {
  const story = db.prepare('SELECT user_id FROM stories WHERE media=? AND expires_at>?').get(`/media/${filename}`, Date.now());
  const attachment = db.prepare('SELECT sender_id,recipient_id,group_id FROM messages WHERE attachment=?').get(`/media/${filename}`);
  const allowed = story && canViewStory(story,req.session.userId);
  const messageAllowed = attachment && (attachment.recipient_id ? [attachment.sender_id,attachment.recipient_id].includes(req.session.userId) : !!groupRole(attachment.group_id,req.session.userId));
  if (!allowed && !messageAllowed) return res.sendStatus(403);
 }
 if(filename.startsWith('post-')){const post=db.prepare('SELECT user_id,visibility FROM posts WHERE media=?').get(`/media/${filename}`);if(!canViewPost(post,req.session.userId))return res.sendStatus(403);}
 if(filename.startsWith('group-')){const group=db.prepare('SELECT id,visibility FROM groups WHERE avatar=?').get(`/media/${filename}`);if(!group||(group.visibility==='closed'&&!groupRole(group.id,req.session.userId)))return res.sendStatus(403);}
 res.sendFile(filePath);
});

function addMessage({ sender, recipient = null, group = null, body = '', attachment = null, kind = 'text', callId = null }) {
 const info = db.prepare('INSERT INTO messages(sender_id,recipient_id,group_id,body,attachment,kind,call_id) VALUES(?,?,?,?,?,?,?)').run(sender, recipient, group, safe(body, 4000), attachment, kind, callId);
 const id = Number(info.lastInsertRowid);
 if (recipient) notify(recipient, 'message', id, kind === 'call' ? safe(body) : `Новое сообщение: ${safe(body || 'Фото', 100)}`);
 if (group) for (const member of db.prepare('SELECT user_id FROM group_members WHERE group_id=? AND user_id<>?').all(group,sender)) notify(member.user_id,'group_message',group,`Новое сообщение в группе: ${safe(body || 'Фото', 100)}`);
 return id;
}
function directAllowed(a, b) {
 const target = db.prepare('SELECT id,hidden FROM users WHERE id=?').get(b);
 if(!target||a===b||isBlocked(a,b))return false;
 const friend=isFriend(a,b),policy=settingsFor(b).dm_policy;
 if(target.hidden&&!friend)return false;
 return policy==='friends'&&friend;
}
function groupRole(groupId, userId) { return db.prepare('SELECT role FROM group_members WHERE group_id=? AND user_id=?').get(groupId, userId)?.role || null; }
function groupCanSee(groupId, userId) { const g = db.prepare('SELECT visibility FROM groups WHERE id=?').get(groupId); return !!g && (g.visibility === 'open' || !!groupRole(groupId, userId)); }

// Authentication and email verification.
app.post('/api/auth/register', async (req, res) => {
 const name = safe(req.body.name, 60), email = safe(req.body.email, 254).toLowerCase(), password = String(req.body.password || ''), confirm = String(req.body.confirm || '');
 const agreed = req.body.privacy === true || req.body.privacy === 'true' || req.body.privacy === 'on';
 if (!name || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Укажите имя и корректный email.' });
 if (!agreed) return res.status(400).json({ error: 'Для регистрации нужно согласиться с политикой конфиденциальности.' });
 if (password.length < 8) return res.status(400).json({ error: 'Пароль должен содержать не меньше 8 символов.' });
 if (password !== confirm) return res.status(400).json({ error: 'Пароли не совпадают.' });
 const ip = req.ip;
 if (!rateLimit(ipLimiter, `reg:${ip}`, 8, 60 * 60 * 1000) || !rateLimit(emailLimiter, `reg:${email}`, 5, 60 * 60 * 1000)) return res.status(429).json({ error: 'Слишком много попыток. Попробуйте позже.' });
 if (db.prepare('SELECT 1 FROM users WHERE email=? COLLATE NOCASE').get(email)) return res.status(409).json({ error: 'Этот email уже зарегистрирован.' });
 if (db.prepare('SELECT 1 FROM users WHERE name=? COLLATE NOCASE').get(name)) return res.status(409).json({ error: 'Это имя уже занято. Выберите другое.' });
 const old = db.prepare('SELECT sent_at FROM email_codes WHERE email=? COLLATE NOCASE').get(email);
 if (old && Date.now() - old.sent_at < 60000) return res.status(429).json({ error: 'Новый код можно запросить через минуту.' });
 try {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const passwordHash = await bcrypt.hash(password, 12);
  const username = usernameFrom(email.split('@')[0]);
  await sendCode(email, code);
  db.prepare(`INSERT INTO email_codes(email,code_hash,name,username,password_hash,expires_at,sent_at,attempts,ip) VALUES(?,?,?,?,?,?,?,0,?)
   ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash,name=excluded.name,username=excluded.username,password_hash=excluded.password_hash,expires_at=excluded.expires_at,sent_at=excluded.sent_at,attempts=0,ip=excluded.ip`).run(email, await bcrypt.hash(code, 10), name, username, passwordHash, Date.now() + 10 * 60000, Date.now(), ip);
  res.json({ ok: true, message: 'Код отправлен на почту. Он действует 10 минут.', devCode: process.env.NODE_ENV === 'production' ? undefined : code });
 } catch (e) { console.error('Почтовая ошибка:', e.message); res.status(502).json({ error: process.env.NODE_ENV === 'production' ? 'Не удалось отправить код. Проверьте настройки почты или обратитесь к администратору.' : (e.message || 'Не удалось отправить код. Проверьте настройки почты.') }); }
});
app.post('/api/auth/verify', async (req, res) => {
 if (!rateLimit(ipLimiter, `verify:${req.ip}`, 30, 60 * 60 * 1000)) return res.status(429).json({ error: 'Слишком много попыток. Попробуйте позже.' });
 const email = safe(req.body.email, 254).toLowerCase(), code = safe(req.body.code, 6);
 const row = db.prepare('SELECT * FROM email_codes WHERE email=? COLLATE NOCASE').get(email);
 if (!row) return res.status(400).json({ error: 'Сначала запросите код подтверждения.' });
 if (Date.now() > row.expires_at) { db.prepare('DELETE FROM email_codes WHERE email=?').run(email); return res.status(400).json({ error: 'Код истёк. Запросите новый.' }); }
 if (row.attempts >= 5) { db.prepare('DELETE FROM email_codes WHERE email=?').run(email); return res.status(429).json({ error: 'Попытки закончились. Запросите новый код.' }); }
 if (!/^\d{6}$/.test(code) || !(await bcrypt.compare(code, row.code_hash))) {
  const attempts = row.attempts + 1; db.prepare('UPDATE email_codes SET attempts=? WHERE email=?').run(attempts, email);
  if (attempts >= 5) db.prepare('DELETE FROM email_codes WHERE email=?').run(email);
  return res.status(400).json({ error: attempts >= 5 ? 'Попытки закончились. Запросите новый код.' : `Неверный код. Осталось попыток: ${5 - attempts}.` });
 }
 try {
  const info = db.prepare('INSERT INTO users(name,username,email,password_hash) VALUES(?,?,?,?)').run(row.name, row.username, email, row.password_hash);
  db.prepare('INSERT OR IGNORE INTO user_settings(user_id) VALUES(?)').run(Number(info.lastInsertRowid));
  db.prepare('DELETE FROM email_codes WHERE email=?').run(email);
  req.session.regenerate(err => {
   if (err) return res.status(500).json({ error: 'Не удалось создать сессию. Попробуйте войти.' });
   req.session.userId = Number(info.lastInsertRowid);
   res.json({ ok: true });
  });
 } catch (e) { res.status(409).json({ error: 'Имя пользователя или email уже заняты.' }); }
});
app.post('/api/auth/resend', async (req, res) => {
 const email = safe(req.body.email, 254).toLowerCase(); const row = db.prepare('SELECT * FROM email_codes WHERE email=? COLLATE NOCASE').get(email);
 if (!row) return res.status(400).json({ error: 'Сначала начните регистрацию.' });
 if (Date.now() - row.sent_at < 60000) return res.status(429).json({ error: 'Повторная отправка доступна через 60 секунд.' });
 if (!rateLimit(ipLimiter, `resend:${req.ip}`, 10, 60 * 60 * 1000) || !rateLimit(emailLimiter, `resend:${email}`, 5, 60 * 60 * 1000)) return res.status(429).json({ error: 'Превышен лимит отправок. Попробуйте позже.' });
 const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
 try { await sendCode(email, code); db.prepare('UPDATE email_codes SET code_hash=?,expires_at=?,sent_at=?,attempts=0,ip=? WHERE email=?').run(await bcrypt.hash(code, 10), Date.now() + 600000, Date.now(), req.ip, email); res.json({ ok: true, message: 'Новый код отправлен.', devCode: process.env.NODE_ENV === 'production' ? undefined : code }); }
 catch (e) { console.error('Почтовая ошибка:', e.message); res.status(502).json({ error: process.env.NODE_ENV === 'production' ? 'Не удалось отправить письмо. Обратитесь к администратору.' : (e.message || 'Не удалось отправить письмо.') }); }
});
app.post('/api/auth/login', async (req, res) => {
 if (!rateLimit(ipLimiter, `login:${req.ip}`, 12, 15 * 60000)) return res.status(429).json({ error: 'Слишком много попыток входа. Подождите 15 минут.' });
 const login = safe(req.body.login, 254); const password = String(req.body.password || '');
 const user = db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE OR username=? COLLATE NOCASE OR name=? COLLATE NOCASE').get(login, login.replace(/^@/, ''), login);
 if (!user || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ error: 'Проверьте имя пользователя и пароль.' });
 req.session.regenerate(err => { if (err) return res.status(500).json({ error: 'Не удалось создать сессию.' }); req.session.userId = user.id; res.json({ ok: true, user: publicUser(user) }); });
});
app.post('/api/auth/logout', (req, res) => { const id = req.session.userId; if (id) { for (const ws of live.get(id) || []) ws.close(1000, 'logout'); live.delete(id); } req.session.destroy(() => { res.clearCookie('krug.sid'); res.json({ ok: true }); }); });
app.get('/api/me', requireAuth, (req, res) => {
 const user = db.prepare('SELECT * FROM users WHERE id=?').get(req.session.userId); if (!user) return res.status(401).json({ error: 'Сессия завершена.' });
 const unreadMessages = db.prepare(`SELECT COUNT(*) n FROM messages m WHERE m.recipient_id=? AND m.read_at IS NULL
  UNION ALL SELECT COUNT(*) n FROM messages m JOIN group_members gm ON gm.group_id=m.group_id AND gm.user_id=? WHERE m.sender_id<>? AND NOT EXISTS(SELECT 1 FROM message_reads mr WHERE mr.message_id=m.id AND mr.user_id=?)`).all(user.id,user.id,user.id,user.id).reduce((a,x)=>a+x.n,0);
 const unreadNotifications = db.prepare('SELECT COUNT(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(user.id).n;
 const settings = settingsDto(user.id);
 res.json({ user: publicUser(user), unreadMessages, unreadNotifications, sound:settings.soundEnabled, settings });
});

app.get('/api/settings', requireAuth, (req,res) => res.json({settings:settingsDto(req.session.userId)}));
app.put('/api/settings', requireAuth, (req,res) => {
 const id=req.session.userId,current=settingsFor(id),body=req.body||{};
 const dmPolicy=['friends','none'].includes(body.dmPolicy)?body.dmPolicy:current.dm_policy;
 const storyVisibility=['friends','public'].includes(body.storyVisibility)?body.storyVisibility:current.story_visibility;
 const asBool=(value,fallback)=>value===true||value==='true'||value==='on'||value===1?1:value===false||value==='false'||value===0?0:fallback;
 const quietStart=/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.quietStart||''))?String(body.quietStart):current.quiet_start;
 const quietEnd=/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.quietEnd||''))?String(body.quietEnd):current.quiet_end;
 const completed=asBool(body.onboardingCompleted,current.onboarding_completed);
 db.prepare(`UPDATE user_settings SET dm_policy=?,story_visibility=?,notify_messages=?,notify_social=?,sound_enabled=?,quiet_enabled=?,quiet_start=?,quiet_end=?,onboarding_completed=? WHERE user_id=?`).run(
  dmPolicy,storyVisibility,asBool(body.notifyMessages,current.notify_messages),asBool(body.notifySocial,current.notify_social),asBool(body.soundEnabled,current.sound_enabled),asBool(body.quietEnabled,current.quiet_enabled),quietStart,quietEnd,completed,id);
 if(Array.isArray(body.interests)){
  const interests=[...new Set(body.interests.map(x=>safe(x,40)).filter(x=>INTEREST_OPTIONS.includes(x)))].slice(0,8);
  const replace=db.transaction(()=>{db.prepare('DELETE FROM user_interests WHERE user_id=?').run(id);const insert=db.prepare('INSERT INTO user_interests(user_id,interest) VALUES(?,?)');for(const interest of interests)insert.run(id,interest);});replace();
 }
 res.json({settings:settingsDto(id)});
});

// Profile and discovery.
app.put('/api/profile', requireAuth, upload.single('avatar'), async (req, res) => {
 try {
  const current = db.prepare('SELECT * FROM users WHERE id=?').get(req.session.userId);
  const name = safe(req.body.name ?? current.name, 60), username = safe(req.body.username ?? current.username, 20).toLowerCase(), bio = safe(req.body.bio ?? current.bio, 500), hidden = req.body.hidden === 'true' || req.body.hidden === 'on';
  if (!name || !/^[a-z0-9_]{3,20}$/.test(username)) return res.status(400).json({ error: 'Юзернейм: 3–20 символов, латиница, цифры и подчёркивание.' });
  const conflict = db.prepare('SELECT 1 FROM users WHERE username=? COLLATE NOCASE AND id<>?').get(username, current.id);
  if (conflict) return res.status(409).json({ error: 'Этот юзернейм уже занят.' });
  if(db.prepare('SELECT 1 FROM users WHERE name=? COLLATE NOCASE AND id<>?').get(name,current.id))return res.status(409).json({error:'Это имя уже занято. Выберите другое.'});
  const avatar = req.file ? await saveImage(req.file, 'avatar') : current.avatar;
  db.prepare('UPDATE users SET name=?,username=?,bio=?,hidden=?,avatar=? WHERE id=?').run(name, username, bio, hidden ? 1 : 0, avatar, current.id);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(current.id)) });
 } catch (e) { res.status(e.status || 400).json({ error: e.message || 'Не удалось сохранить профиль.' }); }
});
app.get('/api/users/search', requireAuth, (req, res) => {
 const q = safe(req.query.q, 40).replace(/^@/, ''); if (q.length < 2) return res.json({ users: [] });
 const rows = db.prepare(`SELECT * FROM users u WHERE (username LIKE ? COLLATE NOCASE OR name LIKE ? COLLATE NOCASE) AND id<>?
  AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?)) LIMIT 20`).all(`%${q}%`,`%${q}%`,req.session.userId,req.session.userId,req.session.userId);
 res.json({ users: rows.map(u => ({ ...publicUser(u, u.hidden && !isFriend(req.session.userId, u.id)), friendship: friendStatus(req.session.userId, u.id) })) });
});
app.get('/api/users/:id', requireAuth, (req, res) => {
 const user = db.prepare('SELECT * FROM users WHERE id=?').get(Number(req.params.id)); if (!user) return res.status(404).json({ error: 'Пользователь не найден.' });
 if(isBlocked(req.session.userId,user.id))return res.status(404).json({error:'Профиль недоступен.'});
 const canSeeDetails = requireFriendOrPublic(req.session.userId, user);
 res.json({ user: publicUser(user, user.hidden && !canSeeDetails), friendship: friendStatus(req.session.userId, user.id), blockedByMe:!!db.prepare('SELECT 1 FROM blocks WHERE blocker_id=? AND blocked_id=?').get(req.session.userId,user.id), friends: canSeeDetails ? db.prepare("SELECT u.id,u.name,u.username,u.avatar FROM friends f JOIN users u ON u.id=CASE WHEN f.from_user=? THEN f.to_user ELSE f.from_user END WHERE (f.from_user=? OR f.to_user=?) AND f.status='accepted'").all(user.id, user.id, user.id) : [] });
});

app.get('/api/search',requireAuth,(req,res)=>{
 const me=req.session.userId,q=safe(req.query.q,60).replace(/^@/,'');if(q.length<2)return res.json({users:[],groups:[]});
 const users=db.prepare(`SELECT * FROM users u WHERE (u.username LIKE ? COLLATE NOCASE OR u.name LIKE ? COLLATE NOCASE) AND u.id<>?
  AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?))
  ORDER BY CASE WHEN u.username LIKE ? COLLATE NOCASE THEN 0 ELSE 1 END,u.name LIMIT 8`).all(`%${q}%`,`%${q}%`,me,me,me,`${q}%`)
  .map(u=>({...publicUser(u,u.hidden&&!isFriend(me,u.id)),friendship:friendStatus(me,u.id)}));
 const groups=db.prepare(`SELECT g.id,g.name,g.description,g.avatar,g.visibility,
  (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id=g.id) member_count
  FROM groups g WHERE g.name LIKE ? COLLATE NOCASE AND (g.visibility='open' OR EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=?))
  ORDER BY g.name LIMIT 6`).all(`%${q}%`,me);
 res.json({users,groups});
});
app.get('/api/discovery',requireAuth,(req,res)=>{
 const me=req.session.userId;
 const users=db.prepare(`SELECT u.id,u.name,u.username,u.avatar,u.bio,
  (SELECT COUNT(*) FROM user_interests mine JOIN user_interests theirs ON theirs.interest=mine.interest WHERE mine.user_id=? AND theirs.user_id=u.id) shared
  FROM users u WHERE u.id<>? AND u.hidden=0
  AND NOT EXISTS(SELECT 1 FROM friends f WHERE f.status='accepted' AND ((f.from_user=? AND f.to_user=u.id) OR (f.from_user=u.id AND f.to_user=?)))
  AND NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?))
  ORDER BY shared DESC,u.created_at DESC LIMIT 8`).all(me,me,me,me,me,me);
 const groups=db.prepare(`SELECT g.id,g.name,g.description,g.avatar,
  (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id=g.id) member_count,
  (SELECT COUNT(*) FROM group_interests gi JOIN user_interests ui ON ui.interest=gi.interest WHERE gi.group_id=g.id AND ui.user_id=?) shared
  FROM groups g WHERE g.visibility='open' AND NOT EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=?)
  ORDER BY shared DESC,g.created_at DESC LIMIT 6`).all(me,me);
 res.json({users,groups,interests:userInterests(me)});
});
app.get('/api/blocks',requireAuth,(req,res)=>{
 const users=db.prepare('SELECT u.id,u.name,u.username,u.avatar FROM blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY b.created_at DESC').all(req.session.userId);
 res.json({users});
});
app.post('/api/users/:id/block',requireAuth,(req,res)=>{
 const me=req.session.userId,target=Number(req.params.id);if(!target||target===me)return res.status(400).json({error:'Нельзя заблокировать этот аккаунт.'});
 if(!db.prepare('SELECT 1 FROM users WHERE id=?').get(target))return res.status(404).json({error:'Пользователь не найден.'});
 const block=db.transaction(()=>{db.prepare('INSERT OR IGNORE INTO blocks(blocker_id,blocked_id) VALUES(?,?)').run(me,target);db.prepare('DELETE FROM friends WHERE (from_user=? AND to_user=?) OR (from_user=? AND to_user=?)').run(me,target,target,me);});block();
 res.json({ok:true});
});
app.delete('/api/users/:id/block',requireAuth,(req,res)=>{db.prepare('DELETE FROM blocks WHERE blocker_id=? AND blocked_id=?').run(req.session.userId,Number(req.params.id));res.json({ok:true});});

// Friendship requests.
app.post('/api/friends/request', requireAuth, (req, res) => {
 const to = Number(req.body.userId); if (!to || to === req.session.userId || !db.prepare('SELECT 1 FROM users WHERE id=?').get(to)) return res.status(404).json({ error: 'Пользователь не найден.' });
 if(isBlocked(req.session.userId,to))return res.status(403).json({error:'Заявку отправить нельзя.'});
 const state = friendStatus(req.session.userId, to); if (state === 'friends') return res.status(409).json({ error: 'Вы уже друзья.' });
 if (state === 'incoming') { db.prepare("UPDATE friends SET status='accepted' WHERE (from_user=? AND to_user=?) OR (from_user=? AND to_user=?)").run(to, req.session.userId, req.session.userId, to); notify(to, 'friend', req.session.userId, 'Заявка в друзья принята.'); return res.json({ friendship: 'friends' }); }
 db.prepare("INSERT INTO friends(from_user,to_user,status) VALUES(?,?,'pending') ON CONFLICT(from_user,to_user) DO UPDATE SET status='pending'").run(req.session.userId, to);
 notify(to, 'friend_request', req.session.userId, 'Вам отправили заявку в друзья.'); res.json({ friendship: 'outgoing' });
});
app.post('/api/friends/respond', requireAuth, (req, res) => {
 const from = Number(req.body.userId), accept = !!req.body.accept; const row = db.prepare("SELECT id FROM friends WHERE from_user=? AND to_user=? AND status='pending'").get(from, req.session.userId);
 if (!row) return res.status(404).json({ error: 'Заявка не найдена.' });
 if (accept) db.prepare("UPDATE friends SET status='accepted' WHERE id=?").run(row.id); else db.prepare('DELETE FROM friends WHERE id=?').run(row.id);
 db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND type='friend_request' AND ref_id=?").run(nowSql(), req.session.userId, String(from));
 if (accept) notify(from, 'friend', req.session.userId, 'Ваша заявка в друзья принята.'); res.json({ ok: true });
});
app.delete('/api/friends/:id', requireAuth, (req, res) => { const other = Number(req.params.id); db.prepare('DELETE FROM friends WHERE (from_user=? AND to_user=?) OR (from_user=? AND to_user=?)').run(req.session.userId, other, other, req.session.userId); res.json({ ok: true }); });

// Chats, attachments and read state.
app.get('/api/chats', requireAuth, (req, res) => {
 const id = req.session.userId;
 const dm = db.prepare(`SELECT u.id,u.name,u.username,u.avatar,u.hidden,
  (SELECT body FROM messages m WHERE (m.sender_id=u.id AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=u.id) ORDER BY m.id DESC LIMIT 1) last,
  (SELECT created_at FROM messages m WHERE (m.sender_id=u.id AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=u.id) ORDER BY m.id DESC LIMIT 1) at,
  (SELECT COUNT(*) FROM messages m WHERE m.sender_id=u.id AND m.recipient_id=? AND m.read_at IS NULL) unread
  FROM users u JOIN friends f ON f.status='accepted' AND ((f.from_user=u.id AND f.to_user=?) OR (f.to_user=u.id AND f.from_user=?))
  WHERE u.id<>? AND EXISTS(SELECT 1 FROM messages m WHERE (m.sender_id=u.id AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=u.id)) GROUP BY u.id`).all(id,id,id,id,id,id,id,id,id,id);
 const gs = db.prepare(`SELECT g.id,g.name,g.avatar,
  (SELECT body FROM messages m WHERE m.group_id=g.id ORDER BY m.id DESC LIMIT 1) last,
  (SELECT created_at FROM messages m WHERE m.group_id=g.id ORDER BY m.id DESC LIMIT 1) at,
  (SELECT COUNT(*) FROM messages m WHERE m.group_id=g.id AND m.sender_id<>? AND NOT EXISTS(SELECT 1 FROM message_reads mr WHERE mr.message_id=m.id AND mr.user_id=?)) unread
  FROM groups g JOIN group_members gm ON gm.group_id=g.id WHERE gm.user_id=? AND EXISTS(SELECT 1 FROM messages m WHERE m.group_id=g.id)`).all(id,id,id);
 res.json({ chats: [...dm.filter(u=>!isBlocked(id,u.id)).map(u => ({ ...u, type: 'direct', name: u.name })), ...gs.map(g => ({ ...g, type: 'group' }))].sort((a,b) => (b.at || '').localeCompare(a.at || '')) });
});
app.get('/api/chats/direct/:id', requireAuth, (req, res) => {
 const me = req.session.userId, peer = Number(req.params.id); if (!directAllowed(me, peer)) return res.status(403).json({ error: 'Переписываться со скрытым профилем могут только друзья.' });
 const messages = db.prepare('SELECT m.*,u.name sender_name,u.username sender_username,u.avatar sender_avatar FROM messages m JOIN users u ON u.id=m.sender_id WHERE (m.sender_id=? AND m.recipient_id=?) OR (m.sender_id=? AND m.recipient_id=?) ORDER BY m.id DESC LIMIT 200').all(me,peer,peer,me).reverse();
 db.prepare('UPDATE messages SET read_at=? WHERE sender_id=? AND recipient_id=? AND read_at IS NULL').run(nowSql(), peer, me);
 db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND type='message' AND ref_id IN (SELECT CAST(id AS TEXT) FROM messages WHERE sender_id=? AND recipient_id=?) AND read_at IS NULL").run(nowSql(), me, peer, me);
 const u = db.prepare('SELECT * FROM users WHERE id=?').get(peer); res.json({ peer: publicUser(u), messages });
});
app.post('/api/chats/direct/:id', requireAuth, upload.single('image'), async (req, res) => {
 const me = req.session.userId, peer = Number(req.params.id); if (!directAllowed(me, peer)) return res.status(403).json({ error: 'Сначала добавьте пользователя в друзья.' });
 try { const attachment = req.file ? await saveImage(req.file, 'story') : null; const body = safe(req.body.body, 4000); if (!body && !attachment) return res.status(400).json({ error: 'Напишите сообщение или прикрепите фото.' }); const id = addMessage({ sender: me, recipient: peer, body, attachment, kind: attachment ? 'image' : 'text' }); res.json({ id }); }
 catch (e) { res.status(e.status || 400).json({ error: e.message || 'Не удалось отправить сообщение.' }); }
});
app.get('/api/chats/group/:id', requireAuth, (req, res) => {
 const me = req.session.userId, gid = Number(req.params.id); if (!groupRole(gid, me)) return res.status(403).json({ error: 'Чат доступен участникам группы.' });
 const messages = db.prepare('SELECT m.*,u.name sender_name,u.username sender_username,u.avatar sender_avatar FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.group_id=? ORDER BY m.id DESC LIMIT 200').all(gid).reverse();
 db.prepare('INSERT OR IGNORE INTO message_reads(message_id,user_id) SELECT id,? FROM messages WHERE group_id=? AND sender_id<>?').run(me,gid,me);
 db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND type='group_message' AND ref_id=? AND read_at IS NULL").run(nowSql(),me,String(gid));
 res.json({ messages, group: db.prepare('SELECT id,name,avatar FROM groups WHERE id=?').get(gid) });
});
app.post('/api/chats/group/:id', requireAuth, upload.single('image'), async (req, res) => {
 const me = req.session.userId, gid = Number(req.params.id); if (!groupRole(gid, me)) return res.status(403).json({ error: 'Вы не состоите в этой группе.' });
 try { const attachment = req.file ? await saveImage(req.file, 'story') : null; const body = safe(req.body.body, 4000); if (!body && !attachment) return res.status(400).json({ error: 'Напишите сообщение или прикрепите фото.' }); const id = addMessage({ sender: me, group: gid, body, attachment, kind: attachment ? 'image' : 'text' }); res.json({ id }); }
 catch (e) { res.status(e.status || 400).json({ error: e.message || 'Не удалось отправить сообщение.' }); }
});

// Notifications include unread message summaries and actionable system items.
app.get('/api/notifications', requireAuth, (req, res) => {
 const id = req.session.userId;
 const incoming = db.prepare("SELECT f.from_user ref_id,u.name,u.username,u.avatar,f.created_at FROM friends f JOIN users u ON u.id=f.from_user WHERE f.to_user=? AND f.status='pending'").all(id).map(x => ({ type: 'friend_request', ref_id: String(x.ref_id), text: `${x.name} (@${x.username}) хочет добавить вас в друзья`, created_at: x.created_at, read_at: null }));
 const items = db.prepare("SELECT * FROM notifications WHERE user_id=? AND type NOT IN ('message','group_message','friend_request','group_invite') ORDER BY id DESC LIMIT 150").all(id);
 const groups = db.prepare("SELECT gi.id,gi.group_id ref_id,g.name,gi.created_at FROM group_invites gi JOIN groups g ON g.id=gi.group_id WHERE gi.to_user=? AND gi.status='pending'").all(id).map(x => ({ type: 'group_invite', ref_id: String(x.ref_id), text: `Приглашение в группу «${x.name}»`, created_at: x.created_at, read_at: null }));
 const unreadMessages = db.prepare(`SELECT m.sender_id ref_id,u.name,u.username,COUNT(*) count,MAX(m.created_at) created_at FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.recipient_id=? AND m.read_at IS NULL GROUP BY m.sender_id`).all(id).map(x => ({ type: 'message', ref_id: String(x.ref_id), text: `${x.name}: ${x.count} непрочитанных сообщений`, created_at: x.created_at, read_at: null }));
 const unreadGroupMessages=db.prepare(`SELECT g.id ref_id,g.name,COUNT(*) count,MAX(m.created_at) created_at FROM messages m JOIN groups g ON g.id=m.group_id JOIN group_members gm ON gm.group_id=g.id AND gm.user_id=? WHERE m.sender_id<>? AND NOT EXISTS(SELECT 1 FROM message_reads mr WHERE mr.message_id=m.id AND mr.user_id=?) GROUP BY g.id`).all(id,id,id).map(x=>({type:'group_message',ref_id:String(x.ref_id),text:`${x.count} новых сообщений в группе «${x.name}»`,created_at:x.created_at,read_at:null}));
 const pref=settingsFor(id),isMessage=n=>['message','group_message','missed_call'].includes(n.type),visible=[...(pref.notify_social?incoming:[]),...(pref.notify_social?groups:[]),...(pref.notify_messages?unreadMessages:[]),...(pref.notify_messages?unreadGroupMessages:[]),...items.filter(n=>isMessage(n)?pref.notify_messages:pref.notify_social)];
 res.json({ notifications: visible.sort((a,b) => b.created_at.localeCompare(a.created_at)) });
});
app.post('/api/notifications/read', requireAuth, (req, res) => { const id=req.session.userId,at=nowSql();db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL').run(at,id);db.prepare('UPDATE messages SET read_at=? WHERE recipient_id=? AND read_at IS NULL').run(at,id);db.prepare('INSERT OR IGNORE INTO message_reads(message_id,user_id) SELECT m.id,? FROM messages m JOIN group_members gm ON gm.group_id=m.group_id AND gm.user_id=? WHERE m.sender_id<>?').run(id,id,id);res.json({ ok: true }); });
app.post('/api/notifications/:type/:ref/read',requireAuth,(req,res)=>{
 const user=req.session.userId,type=safe(req.params.type,30),ref=safe(req.params.ref,80),at=nowSql();
 if(type==='message'){const peer=Number(ref);db.prepare('UPDATE messages SET read_at=? WHERE recipient_id=? AND sender_id=? AND read_at IS NULL').run(at,user,peer);db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND type='message' AND ref_id IN (SELECT CAST(id AS TEXT) FROM messages WHERE recipient_id=? AND sender_id=?)").run(at,user,user,peer);}
 else if(type==='group_message'){const gid=Number(ref);if(!groupRole(gid,user))return res.status(404).json({error:'Группа не найдена.'});db.prepare('INSERT OR IGNORE INTO message_reads(message_id,user_id) SELECT id,? FROM messages WHERE group_id=? AND sender_id<>?').run(user,gid,user);db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND type='group_message' AND ref_id=?").run(at,user,ref);}
 else if(['missed_call','friend_request','friend','group_invite'].includes(type))db.prepare('UPDATE notifications SET read_at=? WHERE user_id=? AND type=? AND ref_id=?').run(at,user,type,ref);
 else return res.status(400).json({error:'Неизвестный тип уведомления.'});
 res.json({ok:true});
});

// Stories: only friends can see one another's stories; active for 24 hours.
app.get('/api/stories', requireAuth, (req, res) => {
 db.prepare('DELETE FROM stories WHERE expires_at<=?').run(Date.now()); const me = req.session.userId;
 const ids = db.prepare("SELECT CASE WHEN from_user=? THEN to_user ELSE from_user END id FROM friends WHERE status='accepted' AND (from_user=? OR to_user=?) UNION SELECT ? id UNION SELECT u.id FROM users u JOIN user_settings s ON s.user_id=u.id WHERE u.hidden=0 AND s.story_visibility='public'").all(me,me,me,me).map(x=>x.id);
 if (!ids.length) return res.json({ stories: [] }); const qs = ids.map(()=>'?').join(',');
 const rows = db.prepare(`SELECT s.*,u.name,u.username,u.avatar,(SELECT COUNT(*) FROM story_views v WHERE v.story_id=s.id AND v.user_id=?) viewed,(SELECT COUNT(*) FROM story_likes l WHERE l.story_id=s.id AND l.user_id=?) liked FROM stories s JOIN users u ON u.id=s.user_id WHERE s.expires_at>? AND s.user_id IN (${qs}) ORDER BY s.created_at`).all(me,me,Date.now(),...ids);
 res.json({ stories: rows.filter(s=>canViewStory(s,me)) });
});
app.post('/api/stories', requireAuth, upload.single('image'), async (req, res) => {
 const body = safe(req.body.body, 500); if (!req.file && !body) return res.status(400).json({ error: 'Добавьте фото или текст истории.' });
 try { const media = req.file ? await saveImage(req.file, 'story') : null; const info = db.prepare('INSERT INTO stories(user_id,body,media,kind,expires_at) VALUES(?,?,?,?,?)').run(req.session.userId, body, media, media ? 'image' : 'text', Date.now() + 24 * 3600000); res.json({ id: Number(info.lastInsertRowid) }); }
 catch (e) { res.status(e.status || 400).json({ error: e.message || 'Не удалось сохранить историю.' }); }
});
app.post('/api/stories/:id/view', requireAuth, (req, res) => {
 const row = db.prepare('SELECT * FROM stories WHERE id=? AND expires_at>?').get(Number(req.params.id), Date.now()); if (!canViewStory(row,req.session.userId)) return res.status(404).json({ error: 'История недоступна.' });
 db.prepare('INSERT OR IGNORE INTO story_views(story_id,user_id) VALUES(?,?)').run(row.id, req.session.userId); res.json({ ok: true });
});
app.post('/api/stories/:id/like', requireAuth, (req, res) => {
 const row = db.prepare('SELECT * FROM stories WHERE id=? AND expires_at>?').get(Number(req.params.id), Date.now()); if (!canViewStory(row,req.session.userId)) return res.status(404).json({ error: 'История недоступна.' });
 db.prepare('INSERT OR IGNORE INTO story_likes(story_id,user_id) VALUES(?,?)').run(row.id, req.session.userId); res.json({ ok: true });
});
app.delete('/api/stories/:id', requireAuth, (req, res) => { const result = db.prepare('DELETE FROM stories WHERE id=? AND user_id=?').run(Number(req.params.id), req.session.userId); result.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'История не найдена.' }); });
app.post('/api/stories/:id/reply', requireAuth, (req, res) => { const row = db.prepare('SELECT * FROM stories WHERE id=? AND expires_at>?').get(Number(req.params.id), Date.now()); if (!row || !directAllowed(req.session.userId, row.user_id)) return res.status(403).json({ error: 'Ответить можно только другу.' }); const body = safe(req.body.body, 1000); if (!body) return res.status(400).json({ error: 'Введите ответ.' }); const id = addMessage({ sender: req.session.userId, recipient: row.user_id, body }); res.json({ id }); });

// Groups and membership management.
app.get('/api/groups', requireAuth, (req, res) => {
 const id = req.session.userId;
 const groups = db.prepare(`SELECT g.*,gm.role,(SELECT COUNT(*) FROM group_members x WHERE x.group_id=g.id) member_count FROM groups g JOIN group_members gm ON gm.group_id=g.id WHERE gm.user_id=? UNION SELECT g.*,NULL role,(SELECT COUNT(*) FROM group_members x WHERE x.group_id=g.id) member_count FROM groups g WHERE g.visibility='open' AND g.owner_id<>? AND NOT EXISTS(SELECT 1 FROM group_members gm WHERE gm.group_id=g.id AND gm.user_id=?)`).all(id,id,id);
 const invites = db.prepare("SELECT gi.id invite_id,g.id,g.name,g.description,g.avatar,g.visibility FROM group_invites gi JOIN groups g ON g.id=gi.group_id WHERE gi.to_user=? AND gi.status='pending'").all(id);
 res.json({ groups, invites });
});
app.post('/api/groups', requireAuth, upload.single('avatar'), async (req, res) => {
 const name = safe(req.body.name, 80), description = safe(req.body.description, 500), visibility = req.body.visibility === 'closed' ? 'closed' : 'open'; if (!name) return res.status(400).json({ error: 'Введите название группы.' });
 try { const avatar = req.file ? await saveImage(req.file, 'group') : null;const topics=[...new Set(safe(req.body.interests,200).split(/[,;]/).map(x=>INTEREST_OPTIONS.find(i=>i.toLowerCase()===x.trim().toLowerCase())).filter(Boolean))].slice(0,4); const create = db.transaction(() => { const g = db.prepare('INSERT INTO groups(name,description,avatar,visibility,owner_id) VALUES(?,?,?,?,?)').run(name,description,avatar,visibility,req.session.userId); db.prepare("INSERT INTO group_members(group_id,user_id,role) VALUES(?,?,'owner')").run(g.lastInsertRowid,req.session.userId);const add=db.prepare('INSERT OR IGNORE INTO group_interests(group_id,interest) VALUES(?,?)');for(const topic of topics)add.run(g.lastInsertRowid,topic);return Number(g.lastInsertRowid); }); res.json({ id: create() }); }
 catch(e) { res.status(e.status || 400).json({ error: e.message || 'Не удалось создать группу.' }); }
});
app.get('/api/groups/:id', requireAuth, (req, res) => {
 const me=req.session.userId,gid=Number(req.params.id),g=db.prepare('SELECT * FROM groups WHERE id=?').get(gid); if(!g||!groupCanSee(gid,me)) return res.status(404).json({error:'Группа не найдена.'});
  const members=db.prepare(`SELECT u.id,u.name,u.username,u.avatar,gm.role FROM group_members gm JOIN users u ON u.id=gm.user_id WHERE gm.group_id=? ORDER BY CASE gm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,u.name`).all(gid);
 res.json({group:{...g,role:groupRole(gid,me)},members});
});
app.post('/api/groups/:id/invite', requireAuth, (req,res)=>{
 const me=req.session.userId,gid=Number(req.params.id); if(!['owner','admin'].includes(groupRole(gid,me))) return res.status(403).json({error:'Приглашать участников могут владелец и администраторы.'});
 const username=safe(req.body.username,20).replace(/^@/,''); const target=db.prepare('SELECT id FROM users WHERE username=? COLLATE NOCASE').get(username); if(!target) return res.status(404).json({error:'Пользователь не найден.'}); if(groupRole(gid,target.id)) return res.status(409).json({error:'Пользователь уже в группе.'});
 const old=db.prepare("SELECT id FROM group_invites WHERE group_id=? AND to_user=? AND status='pending'").get(gid,target.id); if(old) return res.status(409).json({error:'Приглашение уже отправлено.'});
 db.prepare("INSERT INTO group_invites(group_id,from_user,to_user,status) VALUES(?,?,?,'pending') ON CONFLICT(group_id,to_user) DO UPDATE SET from_user=excluded.from_user,status='pending'").run(gid,me,target.id); const g=db.prepare('SELECT name FROM groups WHERE id=?').get(gid); notify(target.id,'group_invite',gid,`Приглашение в группу «${g.name}»`); res.json({ok:true});
});
app.post('/api/groups/:id/join',requireAuth,(req,res)=>{const gid=Number(req.params.id),g=db.prepare('SELECT visibility FROM groups WHERE id=?').get(gid);if(!g)return res.status(404).json({error:'Группа не найдена.'});if(g.visibility!=='open')return res.status(403).json({error:'В закрытую группу можно попасть только по приглашению.'});db.prepare("INSERT OR IGNORE INTO group_members(group_id,user_id,role) VALUES(?,?,'member')").run(gid,req.session.userId);res.json({ok:true});});
app.post('/api/groups/invites/:id/respond',requireAuth,(req,res)=>{
 const id=Number(req.params.id),accept=!!req.body.accept,invite=db.prepare("SELECT * FROM group_invites WHERE id=? AND to_user=? AND status='pending'").get(id,req.session.userId); if(!invite) return res.status(404).json({error:'Приглашение не найдено.'});
 db.prepare('UPDATE group_invites SET status=? WHERE id=?').run(accept?'accepted':'declined',id); if(accept) db.prepare("INSERT OR IGNORE INTO group_members(group_id,user_id,role) VALUES(?,?,'member')").run(invite.group_id,req.session.userId); db.prepare("UPDATE notifications SET read_at=? WHERE user_id=? AND type='group_invite' AND ref_id=?").run(nowSql(),req.session.userId,String(invite.group_id)); res.json({ok:true});
});
app.post('/api/groups/:id/role',requireAuth,(req,res)=>{const gid=Number(req.params.id),actor=req.session.userId,target=Number(req.body.userId),role=req.body.role;if(groupRole(gid,actor)!=='owner'||!['admin','member'].includes(role))return res.status(403).json({error:'Роли может менять владелец группы.'});const r=db.prepare("UPDATE group_members SET role=? WHERE group_id=? AND user_id=? AND role<>'owner'").run(role,gid,target);r.changes?res.json({ok:true}):res.status(404).json({error:'Участник не найден.'});});
app.delete('/api/groups/:id/members/:userId',requireAuth,(req,res)=>{const gid=Number(req.params.id),actor=req.session.userId,target=Number(req.params.userId),ar=groupRole(gid,actor),tr=groupRole(gid,target);if(!tr)return res.status(404).json({error:'Участник не найден.'});if(actor!==target&&!(ar==='owner'||(ar==='admin'&&tr==='member')))return res.status(403).json({error:'Недостаточно прав.'});if(tr==='owner')return res.status(400).json({error:'Владелец не может выйти, пока не удалит группу.'});db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(gid,target);res.json({ok:true});});
app.delete('/api/groups/:id',requireAuth,(req,res)=>{const gid=Number(req.params.id);if(groupRole(gid,req.session.userId)!=='owner')return res.status(403).json({error:'Удалить группу может только владелец.'});db.prepare('DELETE FROM groups WHERE id=?').run(gid);res.json({ok:true});});

// Member timeline, private interactions, discovery and safety controls.
app.get('/api/timeline',requireAuth,(req,res)=>{
 const me=req.session.userId,filter=req.query.filter==='friends'?'friends':'all',page=Math.max(0,Math.min(100,Number.parseInt(req.query.page,10)||0)),pageSize=20,offset=page*pageSize;
 const friendClause=`EXISTS(SELECT 1 FROM friends f WHERE f.status='accepted' AND ((f.from_user=? AND f.to_user=p.user_id) OR (f.from_user=p.user_id AND f.to_user=?)))`;
 const visibility=filter==='friends'?`(p.user_id=? OR (p.visibility IN ('public','friends') AND ${friendClause}))`:`(p.user_id=? OR (p.visibility='public' AND u.hidden=0) OR (p.visibility IN ('public','friends') AND ${friendClause}))`;
 const blocked=`NOT EXISTS(SELECT 1 FROM blocks b WHERE (b.blocker_id=? AND b.blocked_id=p.user_id) OR (b.blocker_id=p.user_id AND b.blocked_id=?))`;
 const params=[me,me,me,me,me];
 const total=db.prepare(`SELECT COUNT(*) n FROM posts p JOIN users u ON u.id=p.user_id WHERE ${visibility} AND ${blocked}`).get(...params).n;
 const items=db.prepare(`SELECT p.id,p.user_id,p.body,p.media,p.visibility,p.created_at,u.name,u.username,u.avatar,u.hidden,
  (SELECT COUNT(*) FROM post_reactions r WHERE r.post_id=p.id) likes_count,
  EXISTS(SELECT 1 FROM post_reactions r WHERE r.post_id=p.id AND r.user_id=?) liked,
  EXISTS(SELECT 1 FROM saved_posts s WHERE s.post_id=p.id AND s.user_id=?) saved,
  (SELECT COUNT(*) FROM post_comments c WHERE c.post_id=p.id) comments_count
  FROM posts p JOIN users u ON u.id=p.user_id WHERE ${visibility} AND ${blocked}
  ORDER BY p.id DESC LIMIT ? OFFSET ?`).all(me,me,...params,pageSize,offset);
 res.json({items,page,total,hasMore:offset+items.length<total,filter});
});
app.post('/api/timeline/posts',requireAuth,upload.single('image'),async(req,res)=>{
 const me=req.session.userId,body=safe(req.body.body,5000),visibility=['public','friends','private'].includes(req.body.visibility)?req.body.visibility:'friends';
 if(!body&&!req.file)return res.status(400).json({error:'Добавьте текст или фотографию.'});
 try{const media=req.file?await saveImage(req.file,'post'):null;const result=db.prepare('INSERT INTO posts(user_id,body,media,visibility) VALUES(?,?,?,?)').run(me,body,media,visibility);res.json({id:Number(result.lastInsertRowid)});}
 catch(e){res.status(e.status||400).json({error:e.message||'Не удалось опубликовать пост.'});}
});
app.delete('/api/timeline/posts/:id',requireAuth,(req,res)=>{
 const row=db.prepare('SELECT id,media FROM posts WHERE id=? AND user_id=?').get(Number(req.params.id),req.session.userId);if(!row)return res.status(404).json({error:'Пост не найден.'});
 db.prepare('DELETE FROM posts WHERE id=?').run(row.id);if(row.media){const file=path.basename(row.media);if(file.startsWith('post-'))fs.rm(path.join(UPLOAD_DIR,file),{force:true},()=>{});}res.json({ok:true});
});
app.post('/api/timeline/posts/:id/like',requireAuth,(req,res)=>{
 const me=req.session.userId,id=Number(req.params.id),post=db.prepare('SELECT * FROM posts WHERE id=?').get(id);if(!canViewPost(post,me))return res.status(404).json({error:'Пост недоступен.'});
 const old=db.prepare('SELECT 1 FROM post_reactions WHERE post_id=? AND user_id=?').get(id,me);
 if(old)db.prepare('DELETE FROM post_reactions WHERE post_id=? AND user_id=?').run(id,me);else{db.prepare('INSERT INTO post_reactions(post_id,user_id) VALUES(?,?)').run(id,me);if(post.user_id!==me)notify(post.user_id,'post_reaction',id,'Кому-то понравился ваш пост.');}
 res.json({liked:!old,likesCount:db.prepare('SELECT COUNT(*) n FROM post_reactions WHERE post_id=?').get(id).n});
});
app.get('/api/timeline/posts/:id/comments',requireAuth,(req,res)=>{
 const id=Number(req.params.id),post=db.prepare('SELECT * FROM posts WHERE id=?').get(id);if(!canViewPost(post,req.session.userId))return res.status(404).json({error:'Пост недоступен.'});
 const comments=db.prepare(`SELECT * FROM (SELECT c.id,c.body,c.created_at,u.id user_id,u.name,u.username,u.avatar FROM post_comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=? ORDER BY c.id DESC LIMIT 50) ORDER BY id`).all(id);res.json({comments});
});
app.post('/api/timeline/posts/:id/comments',requireAuth,(req,res)=>{
 const me=req.session.userId,id=Number(req.params.id),body=safe(req.body.body,1000),post=db.prepare('SELECT * FROM posts WHERE id=?').get(id);if(!canViewPost(post,me))return res.status(404).json({error:'Пост недоступен.'});
 if(!body)return res.status(400).json({error:'Комментарий не может быть пустым.'});if(!rateLimit(ipLimiter,`post-comment:${me}:${id}`,20,10*60000))return res.status(429).json({error:'Слишком много комментариев. Попробуйте позже.'});
 const result=db.prepare('INSERT INTO post_comments(post_id,user_id,body) VALUES(?,?,?)').run(id,me,body),comment=db.prepare('SELECT c.id,c.body,c.created_at,u.id user_id,u.name,u.username,u.avatar FROM post_comments c JOIN users u ON u.id=c.user_id WHERE c.id=?').get(Number(result.lastInsertRowid));
 if(post.user_id!==me)notify(post.user_id,'post_comment',id,'Новый комментарий к вашему посту.');res.json({comment});
});
app.post('/api/timeline/posts/:id/save',requireAuth,(req,res)=>{
 const me=req.session.userId,id=Number(req.params.id),post=db.prepare('SELECT * FROM posts WHERE id=?').get(id);if(!canViewPost(post,me))return res.status(404).json({error:'Пост недоступен.'});
 const old=db.prepare('SELECT 1 FROM saved_posts WHERE user_id=? AND post_id=?').get(me,id);if(old)db.prepare('DELETE FROM saved_posts WHERE user_id=? AND post_id=?').run(me,id);else db.prepare('INSERT INTO saved_posts(user_id,post_id) VALUES(?,?)').run(me,id);
 res.json({saved:!old});
});
app.get('/api/saved-posts',requireAuth,(req,res)=>{
 const me=req.session.userId,items=db.prepare(`SELECT p.id,p.user_id,p.body,p.media,p.visibility,p.created_at,u.name,u.username,u.avatar,
  (SELECT COUNT(*) FROM post_reactions r WHERE r.post_id=p.id) likes_count,
  EXISTS(SELECT 1 FROM post_reactions r WHERE r.post_id=p.id AND r.user_id=?) liked,1 saved,
  (SELECT COUNT(*) FROM post_comments c WHERE c.post_id=p.id) comments_count
  FROM saved_posts s JOIN posts p ON p.id=s.post_id JOIN users u ON u.id=p.user_id WHERE s.user_id=? ORDER BY s.created_at DESC LIMIT 100`).all(me,me).filter(p=>canViewPost(p,me));res.json({items});
});
app.post('/api/reports',requireAuth,(req,res)=>{
 const me=req.session.userId,postId=Number(req.body.postId)||null,targetId=Number(req.body.userId)||null,reason=['spam','harassment','unsafe','other'].includes(req.body.reason)?req.body.reason:'other';
 if(!postId&&!targetId)return res.status(400).json({error:'Выберите публикацию или профиль.'});
 if(targetId===me)return res.status(400).json({error:'Нельзя пожаловаться на собственный профиль.'});
 if(postId){const post=db.prepare('SELECT * FROM posts WHERE id=?').get(postId);if(!canViewPost(post,me))return res.status(404).json({error:'Публикация не найдена.'});}
 if(targetId&&!db.prepare('SELECT 1 FROM users WHERE id=?').get(targetId))return res.status(404).json({error:'Профиль не найден.'});
 if(!rateLimit(ipLimiter,`report:${me}`,5,60*60000))return res.status(429).json({error:'Лимит жалоб достигнут. Попробуйте позже.'});
 db.prepare('INSERT INTO reports(reporter_id,target_user_id,post_id,reason) VALUES(?,?,?,?)').run(me,targetId,postId,reason);res.json({ok:true});
});

// Interest tabs. Reddit uses OAuth; VK uses its official wall.get endpoint.
function interestsFrom(bio) {
 const lower=String(bio||'').toLowerCase(),found=[];
 for(const [key,val] of Object.entries(interestMap)) if(lower.includes(key)&&!found.some(x=>x.title===val[0])) found.push({title:val[0],reddit:val[1],vk:val[2]});
 return found.slice(0,6);
}
app.get('/api/feed',requireAuth,(req,res)=>{
 const me=req.session.userId,user=db.prepare('SELECT bio FROM users WHERE id=?').get(me),bioMatches=interestsFrom(user.bio),chosen=userInterests(me).map(title=>({title,...(interestFeedMap[title]||{})})),matched=[...bioMatches,...chosen.filter(x=>!bioMatches.some(y=>y.title===x.title))];
 for(const it of matched){ db.prepare('INSERT OR IGNORE INTO feed_tabs(user_id,title) VALUES(?,?)').run(me,it.title); const tab=db.prepare('SELECT id FROM feed_tabs WHERE user_id=? AND title=?').get(me,it.title); const count=db.prepare('SELECT COUNT(*) n FROM feed_sources WHERE tab_id=?').get(tab.id).n; if(!count){if(it.reddit)db.prepare('INSERT OR IGNORE INTO feed_sources(tab_id,kind,source) VALUES(?,?,?)').run(tab.id,'reddit',it.reddit);if(it.vk)db.prepare('INSERT OR IGNORE INTO feed_sources(tab_id,kind,source) VALUES(?,?,?)').run(tab.id,'vk',it.vk);} }
 const tabs=db.prepare('SELECT * FROM feed_tabs WHERE user_id=? ORDER BY id').all(me).map(t=>({...t,sources:db.prepare('SELECT * FROM feed_sources WHERE tab_id=?').all(t.id)})); res.json({tabs,matched:matched.map(x=>x.title)});
});
app.post('/api/feed/tabs',requireAuth,(req,res)=>{const title=safe(req.body.title,40);if(title.length<2)return res.status(400).json({error:'Название подборки должно быть не короче двух символов.'});try{const r=db.prepare('INSERT INTO feed_tabs(user_id,title) VALUES(?,?)').run(req.session.userId,title);res.json({id:Number(r.lastInsertRowid)});}catch{res.status(409).json({error:'Такая подборка уже есть.'});}});
app.put('/api/feed/tabs/:id',requireAuth,(req,res)=>{const title=safe(req.body.title,40);const r=db.prepare('UPDATE feed_tabs SET title=? WHERE id=? AND user_id=?').run(title,Number(req.params.id),req.session.userId);r.changes?res.json({ok:true}):res.status(404).json({error:'Подборка не найдена.'});});
app.delete('/api/feed/tabs/:id',requireAuth,(req,res)=>{const r=db.prepare('DELETE FROM feed_tabs WHERE id=? AND user_id=?').run(Number(req.params.id),req.session.userId);r.changes?res.json({ok:true}):res.status(404).json({error:'Подборка не найдена.'});});
app.post('/api/feed/tabs/:id/sources',requireAuth,(req,res)=>{
 const tab=db.prepare('SELECT * FROM feed_tabs WHERE id=? AND user_id=?').get(Number(req.params.id),req.session.userId);if(!tab)return res.status(404).json({error:'Подборка не найдена.'});const kind=req.body.kind==='vk'?'vk':'reddit',source=safe(req.body.source,100).replace(/^r\//,'');
 if(!/^[\w.-]{2,80}$/.test(source))return res.status(400).json({error:'Укажите корректное имя subreddit или короткий адрес сообщества VK.'});try{db.prepare('INSERT INTO feed_sources(tab_id,kind,source) VALUES(?,?,?)').run(tab.id,kind,source);res.json({ok:true});}catch{res.status(409).json({error:'Источник уже добавлен.'});}
});
app.delete('/api/feed/sources/:id',requireAuth,(req,res)=>{const r=db.prepare('DELETE FROM feed_sources WHERE id IN (SELECT fs.id FROM feed_sources fs JOIN feed_tabs t ON t.id=fs.tab_id WHERE fs.id=? AND t.user_id=?)').run(Number(req.params.id),req.session.userId);r.changes?res.json({ok:true}):res.status(404).json({error:'Источник не найден.'});});
let redditToken=null;
async function getRedditToken(){if(redditToken&&redditToken.expires>Date.now()+60000)return redditToken.value;if(!process.env.REDDIT_CLIENT_ID||!process.env.REDDIT_CLIENT_SECRET||!process.env.REDDIT_USERNAME||!process.env.REDDIT_PASSWORD)throw new Error('Настройте OAuth script-app в .env.');const auth=Buffer.from(`${process.env.REDDIT_CLIENT_ID}:${process.env.REDDIT_CLIENT_SECRET}`).toString('base64');const r=await fetch('https://www.reddit.com/api/v1/access_token',{method:'POST',headers:{Authorization:`Basic ${auth}`,'Content-Type':'application/x-www-form-urlencoded','User-Agent':process.env.REDDIT_USER_AGENT||'KrugSocial/1.0'},body:new URLSearchParams({grant_type:'password',username:process.env.REDDIT_USERNAME,password:process.env.REDDIT_PASSWORD})});if(!r.ok)throw new Error(`Reddit OAuth: ${r.status}`);const j=await r.json();redditToken={value:j.access_token,expires:Date.now()+j.expires_in*1000};return j.access_token;}
app.get('/api/feed/tabs/:id/posts',requireAuth,async(req,res)=>{
 const tab=db.prepare('SELECT * FROM feed_tabs WHERE id=? AND user_id=?').get(Number(req.params.id),req.session.userId);if(!tab)return res.status(404).json({error:'Подборка не найдена.'});
 const sources=db.prepare('SELECT * FROM feed_sources WHERE tab_id=?').all(tab.id),items=[];let warning='';
 const page=Math.max(0,Math.min(100,Number.parseInt(req.query.page,10)||0)),pageSize=20,start=page*pageSize;
 for(const s of sources){
  const key=s.kind+':'+s.source,cached=feedCache.get(key);
  if(cached&&cached.expires>Date.now()){items.push(...cached.items);continue;}
  try{
   let found=[];
   if(s.kind==='reddit'){
    const token=await getRedditToken();
    const r=await fetch('https://oauth.reddit.com/r/'+encodeURIComponent(s.source)+'/hot?limit=100',{headers:{Authorization:'Bearer '+token,'User-Agent':process.env.REDDIT_USER_AGENT||'KrugSocial/1.0'}});
    if(!r.ok)throw new Error('Reddit: '+r.status);
    const j=await r.json();
    found=(j.data?.children||[]).map(entry=>{const post=entry.data||{},subreddit=post.subreddit_name_prefixed||'r/'+s.source,author=post.author||'Автор удалён',permalink='https://www.reddit.com'+(post.permalink||''),preview=post.preview?.images?.[0]?.source?.url?.replaceAll('&amp;','&'),image=preview||(post.post_hint==='image'&&post.url?post.url:null);return{title:post.title||'',body:String(post.selftext||''),author,authorUrl:post.author?'https://www.reddit.com/user/'+encodeURIComponent(post.author)+'/':null,authorAvatar:null,source:subreddit,sourceUrl:'https://www.reddit.com/r/'+encodeURIComponent(post.subreddit||s.source),date:new Date(Number(post.created_utc||0)*1000).toISOString(),url:permalink,externalUrl:post.is_self?null:(post.url||null),image,score:Number(post.score)||0,comments:Number(post.num_comments)||0};});
   }else{
    if(!process.env.VK_SERVICE_TOKEN)throw new Error('Добавьте сервисный ключ VK в .env.');
    const vkSource=s.source.replace(/^https?:\/\/(m\.)?vk\.com\//i,'').replace(/^@/,'');
    const numericSource=/^(?:club|public|id)?(\d+)$/i.exec(vkSource);
    const vkTarget=numericSource?'owner_id='+(vkSource.toLowerCase().startsWith('id')?numericSource[1]:'-'+numericSource[1]):'domain='+encodeURIComponent(vkSource);
    const url='https://api.vk.com/method/wall.get?'+vkTarget+'&count=100&extended=1&access_token='+encodeURIComponent(process.env.VK_SERVICE_TOKEN)+'&v=5.199';
    const r=await fetch(url);if(!r.ok)throw new Error('VK: '+r.status);
    const j=await r.json();if(j.error)throw new Error(j.error.error_msg);
    const response=j.response||{},profiles=new Map((response.profiles||[]).map(profile=>[Number(profile.id),profile])),groups=new Map((response.groups||[]).map(group=>[-Number(group.id),group]));
    found=(response.items||[]).map(post=>{const fromId=Number(post.from_id||post.owner_id||0),person=fromId<0?groups.get(fromId):profiles.get(fromId),author=person?.name||[person?.first_name,person?.last_name].filter(Boolean).join(' ')||s.source,screenName=person?.screen_name||(fromId<0?'club'+Math.abs(fromId):'id'+Math.abs(fromId)),photo=(post.attachments||[]).find(a=>a.type==='photo')?.photo,photoUrl=photo?.sizes?.slice().sort((a,b)=>(b.width||0)*(b.height||0)-(a.width||0)*(a.height||0))[0]?.url,link=(post.attachments||[]).find(a=>a.type==='link')?.link;return{title:'',body:String(post.text||''),author,authorUrl:'https://vk.com/'+encodeURIComponent(screenName),authorAvatar:person?.photo_100||person?.photo_50||person?.photo_200||null,source:'VK · '+s.source,sourceUrl:'https://vk.com/'+encodeURIComponent(s.source),date:new Date(Number(post.date||0)*1000).toISOString(),url:'https://vk.com/wall'+post.owner_id+'_'+post.id,externalUrl:link?.url||null,image:photoUrl||null,score:Number(post.likes?.count)||0,comments:Number(post.comments?.count)||0};}).filter(post=>post.body||post.image||post.externalUrl);
   }
   feedCache.set(key,{items:found,expires:Date.now()+20*60000});items.push(...found);
  }catch(e){warning=warning?warning+' · '+e.message:e.message;}
 }
 if(!items.length){
  const note=warning||'Публикаций пока нет. Проверьте источники и настройки API в .env.';
  return res.json({items:[],warning:note,page,total:0,hasMore:false});
 }
 const uniqueItems=Array.from(new Map(items.filter(item=>item.url).map(item=>[item.url,item])).values()).sort((a,b)=>new Date(b.date)-new Date(a.date));
 res.json({items:uniqueItems.slice(start,start+pageSize),warning,page,total:uniqueItems.length,hasMore:start+pageSize<uniqueItems.length});
});

// GigaChat server-side proxy. The credential never reaches the browser.
let gigaToken=null;
async function getGigaToken(){if(gigaToken&&gigaToken.expires>Date.now()+60000)return gigaToken.value;if(!process.env.GIGACHAT_AUTH_KEY)throw new Error('ИИ не настроен: добавьте GIGACHAT_AUTH_KEY в .env.');const r=await fetch('https://ngw.devices.sberbank.ru:9443/api/v2/oauth',{method:'POST',headers:{Authorization:`Basic ${process.env.GIGACHAT_AUTH_KEY}`,'RqUID':crypto.randomUUID(),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({scope:process.env.GIGACHAT_SCOPE||'GIGACHAT_API_PERS'}),signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error(`GigaChat OAuth вернул ${r.status}.`);const j=await r.json();gigaToken={value:j.access_token,expires:Date.now()+Math.min((j.expires_at||Date.now()+1800000)-Date.now(),1800000)};return gigaToken.value;}
app.get('/api/assistant/history',requireAuth,(req,res)=>res.json({messages:Array.isArray(req.session.assistant)?req.session.assistant:[]}));
app.post('/api/assistant',requireAuth,async(req,res)=>{
 const text=safe(req.body.message,4000);if(!text)return res.status(400).json({error:'Напишите сообщение ассистенту.'});const history=Array.isArray(req.session.assistant)?req.session.assistant.slice(-10):[];
 try{const token=await getGigaToken();const r=await fetch('https://api.giga.chat/v1/chat/completions',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({model:process.env.GIGACHAT_MODEL||'GigaChat-3-Ultra',messages:[{role:'system',content:'Ты дружелюбный помощник социальной сети «Pulse». Отвечай на языке пользователя ясно и доброжелательно. Не утверждай, что можешь выполнять действия в аккаунте, если они не доступны.'},...history,{role:'user',content:text}],temperature:0.7}),signal:AbortSignal.timeout(45000)});if(!r.ok)throw new Error(`GigaChat вернул ${r.status}.`);const j=await r.json(),answer=j.choices?.[0]?.message?.content;if(!answer)throw new Error('Пустой ответ от ИИ.');req.session.assistant=[...history,{role:'user',content:text},{role:'assistant',content:answer}].slice(-12);res.json({answer});}
 catch(e){console.error('[GigaChat] Error:',e.message,'cause:',e.cause?.code||e.cause?.message||'unknown');res.status(502).json({error:e.name==='TimeoutError'?'ИИ отвечает дольше обычного. Попробуйте ещё раз.':e.message||'Не удалось связаться с ИИ.'});}
});

// Call records (signaling media flows peer-to-peer through WebRTC).
app.get('/api/calls/:id',requireAuth,(req,res)=>{const id=req.params.id,c=db.prepare('SELECT * FROM calls WHERE id=? AND (from_user=? OR to_user=?)').get(id,req.session.userId,req.session.userId);c?res.json({call:c}):res.status(404).json({error:'Звонок не найден.'});});
app.get('/api/config',requireAuth,(req,res)=>res.json({iceServers:[{urls:'stun:stun.l.google.com:19302'},...(process.env.TURN_URL?[{urls:process.env.TURN_URL,username:process.env.TURN_USERNAME||'',credential:process.env.TURN_CREDENTIAL||''}]:[])]}));
app.post('/api/sound',requireAuth,(req,res)=>{const enabled=!!req.body.enabled;req.session.sound=enabled;db.prepare('UPDATE user_settings SET sound_enabled=? WHERE user_id=?').run(enabled?1:0,req.session.userId);res.json({enabled});});

// Russian-language privacy page and SPA routes.
app.get('/privacy', (req,res)=>res.sendFile(path.join(ROOT,'public','index.html')));
app.get('*',(req,res)=>res.sendFile(path.join(ROOT,'public','index.html')));
app.use((err,req,res,next)=>{console.error(err);if(res.headersSent)return next(err);const status=err.status||(err instanceof multer.MulterError?400:500);const message=err.code==='LIMIT_FILE_SIZE'?'Изображение слишком большое.':err.status?err.message:'Внутренняя ошибка сервера.';res.status(status).json({error:message});});

const wss = new WebSocketServer({ noServer: true });
function sessionIdFrom(req){const cookie=req.headers.cookie||'',part=cookie.split(';').map(s=>s.trim()).find(s=>s.startsWith('krug.sid='));if(!part)return null;let raw;try{raw=decodeURIComponent(part.slice('krug.sid='.length));}catch{return null;}if(!raw.startsWith('s:'))return null;const sid=require('cookie-signature').unsign(raw.slice(2),SESSION_SECRET);return sid||null;}
server.on('upgrade',(req,socket,head)=>{
 if(req.url!=='/ws'){socket.destroy();return;}
 const origin=req.headers.origin;
 if((origin&&!isAllowedOrigin(origin,req))||(!origin&&process.env.NODE_ENV==='production')){socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');socket.destroy();return;}
 const sid=sessionIdFrom(req);if(!sid){socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');socket.destroy();return;}
 const store=new SQLiteSessionStore();store.get(sid,(err,sess)=>{if(err||!sess?.userId){socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');socket.destroy();return;}wss.handleUpgrade(req,socket,head,ws=>{ws.userId=sess.userId;wss.emit('connection',ws,req);});});
});
function send(ws,obj){if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(obj));}
function online(id){return (live.get(Number(id))||new Set()).size>0;}
function presenceToFriends(id,state){const rows=db.prepare("SELECT CASE WHEN from_user=? THEN to_user ELSE from_user END id FROM friends WHERE status='accepted' AND (from_user=? OR to_user=?)").all(id,id,id);for(const row of rows)for(const ws of live.get(row.id)||[])send(ws,{type:'presence',userId:id,online:state});}
wss.on('connection',(ws)=>{
 const id=ws.userId;const set=live.get(id)||new Set();set.add(ws);live.set(id,set);presenceToFriends(id,true);send(ws,{type:'presence:init',onlineIds:db.prepare("SELECT CASE WHEN from_user=? THEN to_user ELSE from_user END id FROM friends WHERE status='accepted' AND (from_user=? OR to_user=?)").all(id,id,id).map(x=>x.id).filter(online)});
 ws.on('message',raw=>{let m;try{m=JSON.parse(raw.toString());}catch{return;}if(!m||typeof m.type!=='string')return;
  if(m.type==='presence:ping'){send(ws,{type:'presence:pong',at:Date.now()});return;}
  if(m.type==='call:invite'){
   const to=Number(m.to),mode=m.mode==='video'?'video':'audio';if(!to||to===id||!directAllowed(id,to)){send(ws,{type:'call:error',error:'Звонить можно друзьям.'});return;}
   if(!online(to)){const callId=crypto.randomUUID();db.prepare('INSERT INTO calls(id,from_user,to_user,mode,status,ended_at) VALUES(?,?,?,?,?,?)').run(callId,id,to,mode,'offline',nowSql());addMessage({sender:id,recipient:to,body:'Пропущенный звонок',kind:'call',callId});notify(to,'missed_call',callId,'Пропущенный звонок');send(ws,{type:'call:unavailable',callId});return;}
   if(activeCalls.has(id)||activeCalls.has(to)){send(ws,{type:'call:busy'});return;}
   const callId=crypto.randomUUID();db.prepare('INSERT INTO calls(id,from_user,to_user,mode,status) VALUES(?,?,?,?,?)').run(callId,id,to,mode,'ringing');activeCalls.set(id,callId);activeCalls.set(to,callId);ws.callId=callId;ws.peerId=to;for(const target of live.get(to)||[]){target.callId=callId;target.peerId=id;send(target,{type:'call:incoming',callId,from:id,mode});}send(ws,{type:'call:ringing',callId,to});
   const timeout=setTimeout(()=>{const pending=db.prepare("SELECT * FROM calls WHERE id=? AND status='ringing'").get(callId);if(!pending)return;db.prepare("UPDATE calls SET status='missed',ended_at=? WHERE id=?").run(nowSql(),callId);activeCalls.delete(id);activeCalls.delete(to);addMessage({sender:id,recipient:to,body:'Пропущенный звонок',kind:'call',callId});notify(to,'missed_call',callId,'Пропущенный звонок');for(const target of live.get(id)||[])send(target,{type:'call:unavailable',callId});for(const target of live.get(to)||[])send(target,{type:'call:ended',callId,status:'missed',duration:0});callTimers.delete(callId);},45000);callTimers.set(callId,timeout);return;
  }
  if(m.type==='call:accept'||m.type==='call:decline'||m.type==='call:offer'||m.type==='call:answer'||m.type==='call:ice'||m.type==='call:end'){
   const callId=safe(m.callId,80),call=db.prepare('SELECT * FROM calls WHERE id=?').get(callId);if(!call||![call.from_user,call.to_user].includes(id))return;const peer=call.from_user===id?call.to_user:call.from_user;const targets=live.get(peer)||new Set();
   if(m.type==='call:accept'){clearTimeout(callTimers.get(callId));callTimers.delete(callId);db.prepare("UPDATE calls SET status='active' WHERE id=?").run(callId);for(const t of targets){t.callId=callId;t.peerId=id;send(t,{type:'call:accepted',callId,from:id});}send(ws,{type:'call:accepted',callId,from:id});return;}
   if(m.type==='call:decline'||m.type==='call:end'){
    const duration=call.status==='active'?Math.max(0,Math.floor((Date.now()-new Date(`${call.started_at.replace(' ','T')}Z`).getTime())/1000)):0;const status=m.type==='call:decline'?'declined':'ended';db.prepare('UPDATE calls SET status=?,ended_at=?,duration=? WHERE id=?').run(status,nowSql(),duration,callId);clearTimeout(callTimers.get(callId));callTimers.delete(callId);activeCalls.delete(call.from_user);activeCalls.delete(call.to_user);
    const mins=Math.floor(duration/60),secs=String(duration%60).padStart(2,'0'),label=duration?`📞 Звонок · ${mins}:${secs}`:m.type==='call:decline'?'📞 Звонок · отклонён':'📞 Звонок · пропущен';
    addMessage({sender:id,recipient:peer,body:label,kind:'call',callId});if(status==='declined')notify(call.from_user,'missed_call',callId,'Звонок отклонён');for(const t of targets)send(t,{type:'call:ended',callId,status,duration});send(ws,{type:'call:ended',callId,status,duration});return;
   }
   if(m.type==='call:offer'||m.type==='call:answer'||m.type==='call:ice'){for(const t of targets)send(t,{type:m.type,callId,from:id,sdp:m.sdp,candidate:m.candidate});}
  }
 });
 ws.on('close',()=>{
  const peers=live.get(id);if(!peers)return;peers.delete(ws);if(peers.size)return;
  live.delete(id);presenceToFriends(id,false);
  const callId=activeCalls.get(id);if(!callId)return;
  const call=db.prepare('SELECT * FROM calls WHERE id=?').get(callId);
  if(call&&['ringing','active'].includes(call.status)){
   const peer=call.from_user===id?call.to_user:call.from_user,active=call.status==='active';
   const duration=active?Math.max(0,Math.floor((Date.now()-new Date(`${call.started_at.replace(' ','T')}Z`).getTime())/1000)):0,status=active?'ended':'missed';
   db.prepare('UPDATE calls SET status=?,ended_at=?,duration=? WHERE id=?').run(status,nowSql(),duration,callId);
   const label=active?`📞 Звонок · ${Math.floor(duration/60)}:${String(duration%60).padStart(2,'0')}`:'Пропущенный звонок';
   addMessage({sender:id,recipient:peer,body:label,kind:'call',callId});if(!active)notify(peer,'missed_call',callId,'Пропущенный звонок');
   for(const target of live.get(peer)||[])send(target,{type:'call:ended',callId,status,duration});
  }
  clearTimeout(callTimers.get(callId));callTimers.delete(callId);activeCalls.delete(id);if(call){activeCalls.delete(call.from_user);activeCalls.delete(call.to_user);}
 });
});

// Seed a small, repeatable local demo without overwriting real accounts.
async function seed(){
 if(process.env.NODE_ENV==='production')return;
 if(db.prepare('SELECT 1 FROM users LIMIT 1').get())return;
 const hash=await bcrypt.hash('KrugDemo2026!',12);
 const insert=db.prepare('INSERT INTO users(name,username,email,password_hash,bio) VALUES(?,?,?,?,?)');
 const alice=Number(insert.run('Алиса','alisa','alisa@krug.local',hash,'Люблю программирование, игры и фотографию. Делаю небольшие веб-проекты.').lastInsertRowid);
 const boris=Number(insert.run('Борис','boris','boris@krug.local',hash,'Играю, слушаю музыку и изучаю дизайн.').lastInsertRowid);
 const mira=Number(insert.run('Мира','mira','mira@krug.local',hash,'Читаю книги, путешествую и снимаю фото.').lastInsertRowid);
 const addSettings=db.prepare('INSERT INTO user_settings(user_id,onboarding_completed) VALUES(?,1)');for(const id of [alice,boris,mira])addSettings.run(id);
 const addInterest=db.prepare('INSERT INTO user_interests(user_id,interest) VALUES(?,?)');for(const [id,items] of [[alice,['Технологии','Игры','Фотография']],[boris,['Игры','Дизайн']],[mira,['Книги','Путешествия','Фотография']]])for(const interest of items)addInterest.run(id,interest);
 db.prepare("INSERT INTO friends(from_user,to_user,status) VALUES(?,?,'accepted'),(?,?,'accepted')").run(alice,boris,boris,alice);
 db.prepare("INSERT INTO messages(sender_id,recipient_id,body,created_at,read_at) VALUES(?,?,? ,datetime('now','-20 minutes'),datetime('now')),(?,?,?,datetime('now','-15 minutes'),NULL),(?,?,?,datetime('now','-8 minutes'),NULL)").run(alice,boris,'Привет! Добро пожаловать в Pulse 🙂',boris,alice,'Спасибо! Уже посмотрел подборки.',alice,boris,'Как тебе новый проект?');
 const g=Number(db.prepare('INSERT INTO groups(name,description,visibility,owner_id) VALUES(?,?,?,?)').run('Креативная мастерская','Обсуждаем идеи, игры и небольшие проекты.','open',alice).lastInsertRowid);
 db.prepare('INSERT INTO group_interests(group_id,interest) VALUES(?,?),(?,?)').run(g,'Игры',g,'Дизайн');
 db.prepare("INSERT INTO group_members(group_id,user_id,role) VALUES(?,?,'owner'),(?,?,'member')").run(g,alice,g,boris);
 db.prepare("INSERT INTO messages(sender_id,group_id,body) VALUES(?,?,?),(?,?,?)").run(alice,g,'Добро пожаловать в нашу группу!',boris,g,'Привет всем!');
 db.prepare('INSERT INTO stories(user_id,body,kind,expires_at) VALUES(?,?,?,?),(?,?,?,?)').run(alice,'Первый день в Pulse ✨','text',Date.now()+86400000,boris,'Делаю что-то новое сегодня','text',Date.now()+86400000);
 const addPost=db.prepare('INSERT INTO posts(user_id,body,visibility) VALUES(?,?,?)');const alicePost=Number(addPost.run(alice,'Запустила первый проект на Pulse. Собираю идеи для следующего — что вы сейчас изучаете?','friends').lastInsertRowid);addPost.run(boris,'Сегодня попробовал новый стиль для небольшого игрового проекта. Фиолетовый с лаймом неожиданно хорошо сочетается.','friends');addPost.run(mira,'Нашла тихое место для чтения и прогулок. Сохранила несколько маршрутов на выходные.','public');db.prepare('INSERT INTO post_reactions(post_id,user_id) VALUES(?,?)').run(alicePost,boris);db.prepare('INSERT INTO post_comments(post_id,user_id,body) VALUES(?,?,?)').run(alicePost,boris,'Расскажи, когда появится демо!');
 db.prepare("INSERT INTO friends(from_user,to_user,status) VALUES(?,?,'pending')").run(mira,alice);
}
setInterval(()=>{db.prepare('DELETE FROM stories WHERE expires_at<=?').run(Date.now());db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());db.prepare('DELETE FROM email_codes WHERE expires_at<?').run(Date.now());},60*60*1000).unref();
const port=Number(process.env.PORT||8002);
seed().then(()=>server.listen(port,()=>console.log(`Pulse запущен: ${process.env.BASE_URL||`http://localhost:${port}`}`))).catch(e=>{console.error('Не удалось подготовить демо-данные:',e);process.exit(1);});
