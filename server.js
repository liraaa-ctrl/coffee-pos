'use strict';
const express = require('express');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.json({ limit: '8mb' }));

/* ================= БАЗА ================= */
const DB_FILE = path.join(__dirname, 'db.json');
let db = {};

function lanIP() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) for (const net of nets[name] || []) if (net.family === 'IPv4' && !net.internal) return net.address;
  return '127.0.0.1';
}
function genPin() { return String(Math.floor(1000 + Math.random() * 9000)); }
function genDeviceToken() { return 'dev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 12); }
function genDeviceId() { return 'd_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8); }
const ACTIVATION_DELAY_MS = 60 * 1000;

const DEFAULT_TEMPLATES = {
  loyaltyActivation: {
    subject: '☕ {{shopName}} — ваша карта лояльности',
    html: `<h2 style="color:#21A038;">☕ {{shopName}} — карта лояльности</h2>
<p>Здравствуйте, <b>{{name}}</b>!</p>
<p>Номер карты: <b style="color:#21A038;">{{code}}</b></p>
<div style="background:#f0f9f1;border:1px dashed #21A038;border-radius:12px;padding:16px;text-align:center;margin:16px 0;">
  <div style="font-size:12px;color:#666;font-weight:700;text-transform:uppercase;">PIN-код</div>
  <div style="font-size:32px;font-weight:900;color:#21A038;letter-spacing:8px;margin-top:6px;">{{pin}}</div>
</div>
<p><a href="{{walletUrl}}" style="display:inline-block;background:#21A038;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;">Открыть карту</a></p>`
  },
  orderReceipt: {
    subject: 'Чек №{{orderId}} — {{shopName}}',
    html: `<h2>Спасибо за покупку!</h2><p>Заказ №{{orderId}} от {{date}}</p>{{items}}<p style="font-size:18px;font-weight:900;">Итого: {{total}} ₽</p>`
  }
};

function applyTemplate(str, vars) {
  return String(str || '').replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] != null ? String(vars[k]) : '');
}

function normalizeOrder(o) {
  let payment = o.payment;
  if (typeof payment === 'string') payment = { method: payment };
  else if (!payment || typeof payment !== 'object') payment = { method: 'Неизвестно' };
  return {
    ...o, payment,
    items: Array.isArray(o.items) ? o.items : [],
    status: o.status || 'pending',
    paymentStatus: o.paymentStatus || (o.status === 'pending-payment' ? 'pending' : 'paid'),
    customerName: o.customerName || 'Гость',
    time: o.time || new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    cancelReason: o.cancelReason || null,
    cancelledAt: o.cancelledAt || null,
    refund: o.refund || null
  };
}

function initDB() {
  if (fs.existsSync(DB_FILE)) { try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch (e) { db = {}; } } else { db = {}; }
  if (!db.users) db.users = [];
  if (!db.products) db.products = [];
  if (!db.shifts) db.shifts = [];
  if (!db.orders) db.orders = [];
  if (!db.customers) db.customers = [];
  if (!db.promos) db.promos = [];
  if (!db.settings) db.settings = {};
  if (!db.emails) db.emails = [];
  if (!db.broadcasts) db.broadcasts = [];
  if (!db.devices) db.devices = [];
  if (!db.settings.smtp) db.settings.smtp = { host: '', port: 587, secure: false, user: '', pass: '', from: '' };
  if (!Array.isArray(db.settings.ads)) db.settings.ads = [];
  if (!db.settings.emailTemplates) db.settings.emailTemplates = JSON.parse(JSON.stringify(DEFAULT_TEMPLATES));
  else for (const k of Object.keys(DEFAULT_TEMPLATES)) if (!db.settings.emailTemplates[k]) db.settings.emailTemplates[k] = JSON.parse(JSON.stringify(DEFAULT_TEMPLATES[k]));
  if (db.settings.accessClosed === undefined) db.settings.accessClosed = false;
  if (db.settings.terminalMode === undefined) db.settings.terminalMode = 'separate'; // 'separate' | 'customer'
  if (db.lastOrderId === undefined) db.lastOrderId = 0;
  if (!db.activeBreak) db.activeBreak = null;

  if (db.users.length === 0) db.users = [
    { id: '1', username: 'admin', password: 'admin', name: 'Администратор', role: 'admin' },
    { id: '2', username: 'barista', password: '1234', name: 'Иван (Бариста)', role: 'barista' }
  ];
  if (db.products.length === 0) db.products = [
    { id: 1, cat: 'coffee', name: 'Эспрессо', price: 150, icon: '☕', modifiers: [] },
    { id: 2, cat: 'coffee', name: 'Американо', price: 170, icon: '☕', modifiers: [] },
    { id: 3, cat: 'coffee', name: 'Капучино', price: 220, icon: '☕', modifiers: [] },
    { id: 4, cat: 'coffee', name: 'Латте', price: 240, icon: '🥛', modifiers: [] },
    { id: 9, cat: 'drinks', name: 'Чай', price: 150, icon: '🍵', modifiers: [] },
    { id: 14, cat: 'bakery', name: 'Круассан', price: 150, icon: '🥐', modifiers: [] },
    { id: 18, cat: 'dessert', name: 'Чизкейк', price: 290, icon: '🍰', modifiers: [] }
  ];
  if (db.customers.length === 0) db.customers = [];
  if (db.promos.length === 0) db.promos = [{ code: 'SALE10', type: 'percent', value: 10 }];
  if (Object.keys(db.settings).length === 0) {
    db.settings = { shopName: 'Coffee POS', exitPin: '1234', ads: [], logoUrl: '', baristaPhoto: '', smtp: { host: '', port: 587, secure: false, user: '', pass: '', from: '' }, accessClosed: false, terminalMode: 'separate', emailTemplates: JSON.parse(JSON.stringify(DEFAULT_TEMPLATES)) };
  }

  db.customers.forEach(c => {
    if (!c.loyaltyPin) c.loyaltyPin = genPin();
    if (c.activationAt === undefined) c.activationAt = Date.now() - 1000;
    if (c.emailSent === undefined) c.emailSent = true;
    if (c.coffeeCount === undefined) c.coffeeCount = 0;
    if (c.freeCoffeeAvailable === undefined) c.freeCoffeeAvailable = false;
    if (!Array.isArray(c.devices)) c.devices = [];
    if (!Array.isArray(c.history)) c.history = [];
  });

  db.orders = db.orders.map(normalizeOrder);
  if (db.banks) delete db.banks;
  saveDB();
}
function saveDB() { try { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); } catch(e) {} }
initDB();
function getNextOrderId() { db.lastOrderId++; saveDB(); return db.lastOrderId.toString(); }

/* ================= УСТРОЙСТВА И ДОСТУП ================= */
function getClientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (xf) return String(xf).split(',')[0].trim();
  return (req.connection && req.connection.remoteAddress) || (req.socket && req.socket.remoteAddress) || 'unknown';
}
function isAdminRequest(req) {
  const auth = req.headers['authorization'] || '';
  if (!auth) return false;
  const token = String(auth).replace(/^Bearer\s+/i, '');
  if (!token.startsWith('token_')) return false;
  const uid = token.slice(6);
  const u = db.users.find(x => x.id === uid);
  return !!(u && u.role === 'admin');
}
function deviceKey(ip, ua) {
  return ip + '|' + (ua || '').slice(0, 120);
}
function trackDevice(ip, ua, role) {
  const key = deviceKey(ip, ua);
  let d = db.devices.find(x => x.key === key);
  const now = Date.now();
  if (!d) {
    d = { id: genDeviceId(), key, ip, ua: ua || '', firstSeen: now, lastSeen: now, role: role || 'unknown', blocked: false };
    db.devices.push(d);
  } else {
    d.lastSeen = now;
    if (role) d.role = role;
  }
  saveDB();
  return d;
}

/* ===== MIDDLEWARE: закрытие доступа ===== */
app.use((req, res, next) => {
  const ua = req.headers['user-agent'] || '';
  const ip = getClientIp(req);
  const url = req.path;

  // Админка и логин — всегда доступны
  const isAdminUrl = url === '/admin' || url.startsWith('/api/admin') || url === '/api/login' || url.startsWith('/uploads');
  if (isAdminUrl) return next();

  if (db.settings.accessClosed && !isAdminRequest(req)) {
    // Возвращаем "сервер недоступен" — 503
    return res.status(503).type('html').send(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Сервер недоступен</title><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#171311;color:#ece6e1;font-family:Inter,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center}div{padding:40px}h1{font-size:28px;margin-bottom:12px}p{color:#9e8a80;line-height:1.5}</style></head><body><div><h1>Сервер недоступен</h1><p>Доступ к сервису временно ограничен.<br>Обратитесь к администратору.</p></div></body></html>`);
  }
  next();
});

app.use(express.static(path.join(__dirname, 'public')));

app.get('/terminal', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'terminal.html')));
app.get('/customer', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'customer.html')));
app.get('/barista', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'barista.html')));
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.get('/pay', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'pay.html')));
app.get('/loyalty', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'loyalty-register.html')));
app.get('/wallet', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'wallet.html')));

/* ================= ЛОЯЛЬНОСТЬ ================= */
function processLoyaltyOrder(order, customer) {
  if (!customer) return;
  const total = Number(order.total) || 0;
  if (order.freeCoffeeUsed) customer.freeCoffeeAvailable = false;
  const earned = Math.floor(total * 0.05);
  customer.bonus = (customer.bonus || 0) + earned;
  if (!order.freeCoffeeUsed) {
    let coffeeQty = 0;
    (order.items || []).forEach(it => {
      let cat = it.cat;
      if (!cat) {
        const prod = db.products.find(p => (it.productId && p.id == it.productId) || (it.id && p.id == it.id) || (it.name && p.name === it.name));
        if (prod) cat = prod.cat;
      }
      if (cat === 'coffee') coffeeQty += Number(it.qty || it.quantity || 1) || 0;
    });
    if (coffeeQty > 0) {
      customer.coffeeCount = (customer.coffeeCount || 0) + coffeeQty;
      while (customer.coffeeCount >= 7) { customer.coffeeCount -= 7; customer.freeCoffeeAvailable = true; }
    }
  }
  customer.history.push({ orderId: order.id, total, earned, freeCoffeeUsed: !!order.freeCoffeeUsed, date: new Date().toISOString() });
  saveDB();
  io.to('pos').emit('customers-updated');
  if (customer.freeCoffeeAvailable) io.to('pos').emit('free-coffee-ready', { customerId: customer.id, name: customer.name });
}

async function sendEmail(to, subject, html, opts = {}) {
  const smtp = (db.settings && db.settings.smtp) || {};
  const host = process.env.SMTP_HOST || smtp.host;
  const port = Number(process.env.SMTP_PORT || smtp.port || 587);
  const user = process.env.SMTP_USER || smtp.user;
  const pass = process.env.SMTP_PASS || smtp.pass;
  const from = process.env.SMTP_FROM || smtp.from || user;
  const record = { id: 'em_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), dir: 'out', from: from || 'noreply@local', to, subject, html, date: new Date().toISOString(), status: 'pending', messageId: null, read: true, meta: opts.meta || null };
  if (!host || !user || !pass) { record.status = 'failed'; record.error = 'SMTP не настроен'; db.emails.push(record); saveDB(); return { ok: false, error: 'SMTP не настроен', emailId: record.id }; }
  try {
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } });
    const info = await transporter.sendMail({ from, to, subject, html });
    record.status = 'sent'; record.messageId = info.messageId;
    db.emails.push(record); saveDB();
    return { ok: true, messageId: info.messageId, emailId: record.id };
  } catch (e) {
    record.status = 'failed'; record.error = e.message;
    db.emails.push(record); saveDB();
    return { ok: false, error: e.message, emailId: record.id };
  }
}

async function sendBroadcast(subject, html) {
  const recipients = db.customers.filter(c => c.email).map(c => c.email);
  const bc = { id: 'bc_' + Date.now(), subject, html, date: new Date().toISOString(), total: recipients.length, sent: 0, failed: 0, status: 'sending' };
  db.broadcasts.push(bc); saveDB();
  for (const to of recipients) { const r = await sendEmail(to, subject, html, { meta: { broadcastId: bc.id } }); if (r.ok) bc.sent++; else bc.failed++; saveDB(); }
  bc.status = 'sent'; bc.finishedAt = new Date().toISOString(); saveDB();
  return bc;
}

function genLoyaltyCode() { let code; do { code = 'LOY-' + Math.floor(100000 + Math.random() * 900000); } while (db.customers.find(c => c.loyaltyCode === code)); return code; }

async function sendActivationEmail(customer) {
  const baseUrl = `http://${lanIP()}:${PORT}`;
  const walletUrl = `${baseUrl}/wallet?code=${customer.loyaltyCode}`;
  const tpl = (db.settings.emailTemplates && db.settings.emailTemplates.loyaltyActivation) || DEFAULT_TEMPLATES.loyaltyActivation;
  const vars = { shopName: db.settings.shopName || 'Coffee POS', name: customer.name, code: customer.loyaltyCode, pin: customer.loyaltyPin, walletUrl };
  const result = await sendEmail(customer.email, applyTemplate(tpl.subject, vars), applyTemplate(tpl.html, vars), { meta: { type: 'loyaltyActivation', customerId: customer.id } });
  if (result.ok) { customer.emailSent = true; saveDB(); }
  return result;
}
function scheduleActivationEmail(customerId) {
  const c = db.customers.find(x => x.id === customerId); if (!c) return;
  const delay = Math.max(0, (c.activationAt || 0) - Date.now()) + 150;
  setTimeout(async () => { const fresh = db.customers.find(x => x.id === customerId); if (!fresh || fresh.emailSent) return; await sendActivationEmail(fresh); }, delay);
}
function processPendingActivations() {
  const now = Date.now();
  db.customers.forEach(c => {
    if (c.emailSent) return;
    if (!c.activationAt) { c.activationAt = now - 1000; c.emailSent = true; saveDB(); return; }
    if (c.activationAt <= now) sendActivationEmail(c).catch(e => console.error(e));
    else scheduleActivationEmail(c.id);
  });
}

app.post('/api/loyalty/register', async (req, res) => {
  try {
    const { phone, email, firstName, lastName, os } = req.body;
    if (!phone || !email || !firstName) return res.status(400).json({ error: 'Заполните обязательные поля' });
    if (db.customers.find(c => c.phone === phone)) return res.status(400).json({ error: 'Этот телефон уже зарегистрирован' });
    const code = genLoyaltyCode(); const pin = genPin(); const activationAt = Date.now() + ACTIVATION_DELAY_MS;
    const customer = { id: 'cust_' + Date.now(), phone, email, firstName, lastName: lastName || '', name: (firstName + ' ' + (lastName || '')).trim(), os: os || 'other', loyaltyCode: code, loyaltyPin: pin, activationAt, emailSent: false, bonus: 0, coffeeCount: 0, freeCoffeeAvailable: false, devices: [], createdAt: new Date().toISOString(), history: [] };
    db.customers.push(customer); saveDB(); scheduleActivationEmail(customer.id);
    res.json({ ok: true, code, activationIn: Math.ceil(ACTIVATION_DELAY_MS / 1000), message: 'Карта активируется.' });
  } catch (e) { res.status(500).json({ error: 'Ошибка' }); }
});

app.get('/api/loyalty/status', (req, res) => {
  const code = req.query.code; if (!code) return res.status(400).json({ error: 'Нет кода' });
  const c = db.customers.find(x => x.loyaltyCode === code); if (!c) return res.status(404).json({ error: 'Карта не найдена' });
  const now = Date.now();
  if (c.activationAt && now < c.activationAt) return res.json({ ok: true, activated: false, waitSeconds: Math.ceil((c.activationAt - now) / 1000) });
  res.json({ ok: true, activated: true });
});

app.post('/api/loyalty/verify', (req, res) => {
  const { code, pin } = req.body || {};
  if (!code || !pin) return res.status(400).json({ error: 'Введите код и PIN' });
  const c = db.customers.find(x => x.loyaltyCode === code); if (!c) return res.status(404).json({ error: 'Карта не найдена' });
  if (c.activationAt && Date.now() < c.activationAt) { const wait = Math.ceil((c.activationAt - Date.now()) / 1000); return res.status(400).json({ error: `Подождите ${wait} сек.` }); }
  if (String(c.loyaltyPin) !== String(pin)) return res.status(401).json({ error: 'Неверный PIN-код' });
  const deviceToken = genDeviceToken();
  c.devices.push({ token: deviceToken, createdAt: Date.now(), ua: req.headers['user-agent'] || '' });
  saveDB();
  res.json({ ok: true, deviceToken, name: c.name, firstName: c.firstName, lastName: c.lastName, phone: c.phone, email: c.email, bonus: c.bonus || 0, coffeeCount: c.coffeeCount || 0, freeCoffeeAvailable: !!c.freeCoffeeAvailable, code: c.loyaltyCode, os: c.os || 'other' });
});

app.post('/api/loyalty/device-auth', (req, res) => {
  const { code, deviceToken } = req.body || {};
  if (!code || !deviceToken) return res.status(400).json({ error: 'missing' });
  const c = db.customers.find(x => x.loyaltyCode === code); if (!c) return res.status(404).json({ error: 'not found' });
  if (!c.devices.find(d => d.token === deviceToken)) return res.status(401).json({ error: 'device not bound' });
  res.json({ ok: true, name: c.name, firstName: c.firstName, lastName: c.lastName, phone: c.phone, email: c.email, bonus: c.bonus || 0, coffeeCount: c.coffeeCount || 0, freeCoffeeAvailable: !!c.freeCoffeeAvailable, code: c.loyaltyCode, os: c.os || 'other' });
});

app.post('/api/loyalty/unbind-device', (req, res) => {
  const { code, deviceToken } = req.body || {};
  const c = db.customers.find(x => x.loyaltyCode === code); if (!c) return res.status(404).json({ error: 'not found' });
  c.devices = (c.devices || []).filter(d => d.token !== deviceToken); saveDB(); res.json({ ok: true });
});

app.get('/api/loyalty/find', (req, res) => {
  const raw = String(req.query.phone || '').replace(/\D/g, ''); if (raw.length < 10) return res.status(400).json({ error: 'Введите телефон полностью' });
  const tail = raw.slice(-10);
  const c = db.customers.find(x => String(x.phone || '').replace(/\D/g, '').slice(-10) === tail);
  if (!c) return res.status(404).json({ error: 'Клиент не найден' });
  res.json({ ok: true, id: c.id, name: c.name, phone: c.phone, email: c.email || '', bonus: c.bonus || 0, coffeeCount: c.coffeeCount || 0, freeCoffeeAvailable: !!c.freeCoffeeAvailable, loyaltyCode: c.loyaltyCode || null });
});

app.get('/api/loyalty/history', (req, res) => {
  const code = req.query.code; if (!code) return res.status(400).json({ error: 'Нет кода' });
  const c = db.customers.find(x => x.loyaltyCode === code); if (!c) return res.status(404).json({ error: 'Карта не найдена' });
  const orders = db.orders.filter(o => String(o.loyaltyId) === String(c.id)).filter(o => o.status !== 'pending-payment').sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 50).map(o => ({ id: o.id, time: o.time, total: o.total, status: o.status, paymentMethod: (o.payment && o.payment.method) || '—', items: (o.items || []).map(it => ({ name: it.name, qty: it.qty || it.quantity || 1, price: it.price })), earned: Math.floor((o.total || 0) * 0.05) }));
  res.json({ ok: true, orders, total: orders.length });
});

/* ================= API ================= */
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  const user = db.users.find(u => u.username === username && u.password === password);
  if (user) res.json({ ok: true, token: 'token_' + user.id, user: { id: user.id, name: user.name, role: user.role } });
  else res.status(401).json({ ok: false, error: 'Неверный логин или пароль' });
});
app.get('/api/products', (req, res) => res.json(db.products));
app.get('/api/customers', (req, res) => res.json(db.customers));
app.get('/api/promos', (req, res) => res.json(db.promos));
app.get('/api/settings', (req, res) => res.json(db.settings));
app.get('/api/orders', (req, res) => res.json(db.orders));
app.get('/api/break', (req, res) => res.json(db.activeBreak));
app.get('/api/shift', (req, res) => res.json(db.shifts.find(s => s.status === 'open') || null));
app.get('/api/terminal-mode', (req, res) => res.json({ mode: db.settings.terminalMode || 'separate' }));

app.post('/api/shift/open', (req, res) => {
  const { baristaId, baristaName, cashStart } = req.body;
  if (db.shifts.find(s => s.status === 'open')) return res.status(400).json({ error: 'Смена уже открыта' });
  const s = { id: Date.now().toString(), baristaId, baristaName, cashStart: Number(cashStart), startTime: Date.now(), status: 'open' };
  db.shifts.push(s); saveDB(); res.json({ ok: true, shift: s });
});
app.post('/api/shift/close', (req, res) => {
  const s = db.shifts.find(x => x.status === 'open');
  if (s) { s.status = 'closed'; s.endTime = Date.now(); saveDB(); }
  res.json({ ok: true });
});

app.post('/api/orders', (req, res) => {
  const { items, total, payment, customerName, loyaltyId, loyaltyAction, loyaltySpent, tip, freeCoffeeUsed, paymentInfo } = req.body;
  const order = { id: getNextOrderId(), customerName: customerName || 'Гость', items: items || [], total: Number(total) || 0, payment: { method: payment || 'Неизвестно', ...(paymentInfo || {}) }, tip: Number(tip) || 0, status: 'pending', paymentStatus: 'paid', time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }), createdAt: Date.now(), loyaltyId: loyaltyId || null, freeCoffeeUsed: !!freeCoffeeUsed, cancelReason: null, cancelledAt: null, refund: null };
  db.orders.push(order); saveDB();
  if (loyaltyId) { const c = db.customers.find(x => x.id === loyaltyId); if (c) { if (loyaltyAction === 'spend' && loyaltySpent) c.bonus = Math.max(0, (c.bonus || 0) - loyaltySpent); if (loyaltyAction === 'earn' || !loyaltyAction) processLoyaltyOrder(order, c); } }
  io.to('barista').emit('new-order', order);
  io.to('customer').emit('new-order', order);
  res.json({ ok: true, order });
});

app.post('/api/orders/:id/refund', (req, res) => {
  const { id } = req.params; const { method } = req.body || {};
  const order = db.orders.find(o => String(o.id) === String(id)); if (!order) return res.status(404).json({ error: 'Заказ не найден' });
  if (order.status !== 'cancelled') return res.status(400).json({ error: 'Возврат только для отменённых' });
  if (order.refund) return res.status(400).json({ error: 'Возврат уже выполнен' });
  if (!['cash', 'card', 'bonus'].includes(method)) return res.status(400).json({ error: 'Неверный способ возврата' });
  const total = Number(order.total) || 0; const paymentMethod = String((order.payment && order.payment.method) || ''); const paidByCard = /карт|сбп/i.test(paymentMethod);
  let refundAmount = 0; let description = '';
  if (method === 'cash') { refundAmount = total; description = 'Возврат наличными: ' + refundAmount + ' ₽'; }
  else if (method === 'card') { if (!paidByCard) return res.status(400).json({ error: 'Заказ был оплачен не картой' }); refundAmount = total; description = 'Возврат на карту: ' + refundAmount + ' ₽'; }
  else if (method === 'bonus') {
    if (!order.loyaltyId) return res.status(400).json({ error: 'У заказа нет карты лояльности' });
    const c = db.customers.find(x => x.id === order.loyaltyId); if (!c) return res.status(400).json({ error: 'Клиент не найден' });
    refundAmount = Math.floor(total / 2); c.bonus = (c.bonus || 0) + refundAmount; description = 'Возврат бонусами: ' + refundAmount + ' ₽ (50%)';
    saveDB(); io.to('pos').emit('customers-updated');
  }
  order.refund = { method, amount: refundAmount, description, date: new Date().toISOString(), by: req.body.by || 'Администратор' };
  saveDB(); io.to('pos').emit('orders-updated'); io.to('admin').emit('orders-updated');
  res.json({ ok: true, refund: order.refund });
});

/* ================= АДМИНКА ================= */
app.get('/api/admin/users', (req, res) => res.json(db.users));
app.post('/api/admin/users', (req, res) => { const { name, username, password, role } = req.body; if (db.users.find(u => u.username === username)) return res.status(400).json({ error: 'Логин занят' }); db.users.push({ id: Date.now().toString(), name, username, password, role }); saveDB(); res.json({ ok: true }); });
app.put('/api/admin/users/:id', (req, res) => { const i = db.users.findIndex(u => u.id === req.params.id); if (i !== -1) { db.users[i] = { ...db.users[i], ...req.body }; saveDB(); res.json({ ok: true }); } else res.status(404).json({}); });
app.delete('/api/admin/users/:id', (req, res) => { db.users = db.users.filter(u => u.id !== req.params.id); saveDB(); res.json({ ok: true }); });

app.post('/api/admin/products', (req, res) => { const { name, price, cat, icon, modifiers } = req.body; db.products.push({ id: Date.now(), name, price: Number(price), cat, icon: icon || '📦', modifiers: modifiers || [] }); saveDB(); io.to('pos').emit('menu-updated'); res.json({ ok: true }); });
app.put('/api/admin/products/:id', (req, res) => { const i = db.products.findIndex(p => p.id == req.params.id); if (i !== -1) { db.products[i] = { ...db.products[i], ...req.body, price: Number(req.body.price), modifiers: req.body.modifiers || [] }; saveDB(); io.to('pos').emit('menu-updated'); res.json({ ok: true }); } else res.status(404).json({}); });
app.delete('/api/admin/products/:id', (req, res) => { db.products = db.products.filter(p => p.id != req.params.id); saveDB(); io.to('pos').emit('menu-updated'); res.json({ ok: true }); });

app.post('/api/admin/customers', (req, res) => { const { name, phone, bonus, email, loyaltyCode, loyaltyPin } = req.body; if (db.customers.find(c => c.phone === phone)) return res.status(400).json({ error: 'Телефон уже есть' }); db.customers.push({ id: Date.now().toString(), name, phone, email: email || '', bonus: Number(bonus) || 0, loyaltyCode: loyaltyCode || undefined, loyaltyPin: loyaltyPin || genPin(), activationAt: Date.now() - 1000, emailSent: true, coffeeCount: 0, freeCoffeeAvailable: false, devices: [], history: [] }); saveDB(); io.to('pos').emit('customers-updated'); res.json({ ok: true }); });
app.put('/api/admin/customers/:id', (req, res) => { const i = db.customers.findIndex(c => c.id === req.params.id); if (i !== -1) { db.customers[i] = { ...db.customers[i], ...req.body, bonus: Number(req.body.bonus) }; if (!db.customers[i].loyaltyPin) db.customers[i].loyaltyPin = genPin(); saveDB(); io.to('pos').emit('customers-updated'); res.json({ ok: true }); } else res.status(404).json({}); });
app.delete('/api/admin/customers/:id', (req, res) => { db.customers = db.customers.filter(c => c.id !== req.params.id); saveDB(); res.json({ ok: true }); });

app.post('/api/admin/promos', (req, res) => { const { code, type, value } = req.body; if (db.promos.find(p => p.code === code.toUpperCase())) return res.status(400).json({ error: 'Код существует' }); db.promos.push({ code: code.toUpperCase(), type, value: Number(value) }); saveDB(); io.to('pos').emit('promos-updated'); res.json({ ok: true }); });
app.put('/api/admin/promos/:code', (req, res) => { const i = db.promos.findIndex(p => p.code === req.params.code); if (i !== -1) { db.promos[i] = { ...db.promos[i], ...req.body, value: Number(req.body.value) }; saveDB(); io.to('pos').emit('promos-updated'); res.json({ ok: true }); } else res.status(404).json({}); });
app.delete('/api/admin/promos/:code', (req, res) => { db.promos = db.promos.filter(p => p.code !== req.params.code); saveDB(); res.json({ ok: true }); });

app.post('/api/admin/settings', (req, res) => {
  const prevTerminalMode = db.settings.terminalMode;
  db.settings = { ...db.settings, ...req.body }; saveDB(); io.emit('settings-updated'); res.json({ ok: true });
  if (req.body.terminalMode && req.body.terminalMode !== prevTerminalMode) {
    io.emit('terminal-mode-changed', { mode: req.body.terminalMode });
  }
});

app.post('/api/admin/terminal-mode', (req, res) => {
  const { mode } = req.body || {};
  if (!['separate', 'customer'].includes(mode)) return res.status(400).json({ error: 'Неверный режим' });
  db.settings.terminalMode = mode; saveDB();
  io.emit('terminal-mode-changed', { mode });
  res.json({ ok: true, mode });
});

app.post('/api/admin/smtp-test', async (req, res) => {
  const { to } = req.body; if (!to) return res.status(400).json({ error: 'Укажите email' });
  const result = await sendEmail(to, 'Тест SMTP', '<h1>✅ SMTP работает!</h1>');
  res.json(result);
});

/* ===== ПОЧТА ===== */
app.get('/api/admin/emails', (req, res) => {
  let list = [...db.emails];
  const dir = req.query.dir; if (dir === 'in' || dir === 'out') list = list.filter(e => e.dir === dir);
  const q = String(req.query.search || '').toLowerCase();
  if (q) list = list.filter(e => (e.subject || '').toLowerCase().includes(q) || (e.to || '').toLowerCase().includes(q) || (e.from || '').toLowerCase().includes(q));
  list.sort((a, b) => new Date(b.date) - new Date(a.date));
  res.json(list.slice(0, 200));
});
app.get('/api/admin/emails/:id', (req, res) => { const e = db.emails.find(x => x.id === req.params.id); if (!e) return res.status(404).json({ error: 'not found' }); res.json(e); });
app.post('/api/admin/emails/:id/read', (req, res) => { const e = db.emails.find(x => x.id === req.params.id); if (e) { e.read = true; saveDB(); } res.json({ ok: true }); });
app.delete('/api/admin/emails/:id', (req, res) => { db.emails = db.emails.filter(x => x.id !== req.params.id); saveDB(); res.json({ ok: true }); });
app.post('/api/admin/emails/send', async (req, res) => { const { to, subject, html } = req.body || {}; if (!to || !subject || !html) return res.status(400).json({ error: 'Заполните поля' }); const result = await sendEmail(to, subject, html); res.json(result); });
app.post('/api/admin/emails/:id/reply', async (req, res) => {
  const original = db.emails.find(x => x.id === req.params.id); if (!original) return res.status(404).json({ error: 'not found' });
  const { html } = req.body || {}; if (!html) return res.status(400).json({ error: 'Пустой ответ' });
  const to = original.dir === 'in' ? original.from : original.to;
  const subject = /^Re:/i.test(original.subject) ? original.subject : ('Re: ' + original.subject);
  const result = await sendEmail(to, subject, html, { meta: { inReplyTo: original.id } });
  res.json(result);
});
app.post('/api/admin/emails/incoming', (req, res) => {
  const { from, to, subject, html } = req.body || {}; if (!from || !subject) return res.status(400).json({ error: 'Нужны from и subject' });
  const record = { id: 'em_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6), dir: 'in', from, to: to || (db.settings.smtp && db.settings.smtp.user) || 'shop@local', subject, html: html || '', date: new Date().toISOString(), status: 'received', read: false, meta: null };
  db.emails.push(record); saveDB(); io.to('admin').emit('emails-updated'); res.json({ ok: true, emailId: record.id });
});
app.get('/api/admin/broadcasts', (req, res) => { const list = [...db.broadcasts].sort((a, b) => new Date(b.date) - new Date(a.date)); res.json(list); });
app.post('/api/admin/broadcast', async (req, res) => {
  const { subject, html } = req.body || {}; if (!subject || !html) return res.status(400).json({ error: 'Заполните поля' });
  const recipients = db.customers.filter(c => c.email).length;
  if (recipients === 0) return res.status(400).json({ error: 'Нет клиентов с email' });
  res.json({ ok: true, recipients, message: 'Рассылка запущена' });
  sendBroadcast(subject, html).catch(e => console.error(e));
});
app.get('/api/admin/templates', (req, res) => res.json(db.settings.emailTemplates || DEFAULT_TEMPLATES));
app.post('/api/admin/templates', (req, res) => {
  const { key, subject, html } = req.body || {}; if (!key) return res.status(400).json({ error: 'Нужен ключ' });
  if (!db.settings.emailTemplates) db.settings.emailTemplates = {};
  db.settings.emailTemplates[key] = { subject: subject || '', html: html || '' };
  saveDB(); res.json({ ok: true });
});

/* ===== УСТРОЙСТВА И ДОСТУП ===== */
app.get('/api/admin/devices', (req, res) => {
  const list = [...db.devices].sort((a, b) => b.lastSeen - a.lastSeen).map(d => ({ ...d, online: onlineDevices.has(d.key) }));
  res.json(list);
});
app.post('/api/admin/devices/:id/block', (req, res) => {
  const d = db.devices.find(x => x.id === req.params.id); if (!d) return res.status(404).json({ error: 'not found' });
  d.blocked = !!req.body.blocked; saveDB(); res.json({ ok: true, blocked: d.blocked });
});
app.delete('/api/admin/devices/:id', (req, res) => { db.devices = db.devices.filter(x => x.id !== req.params.id); saveDB(); res.json({ ok: true }); });

app.get('/api/admin/access', (req, res) => res.json({ closed: !!db.settings.accessClosed }));
app.post('/api/admin/access', (req, res) => {
  const { closed } = req.body || {};
  db.settings.accessClosed = !!closed; saveDB();
  io.emit('access-changed', { closed: !!closed });
  if (closed) {
    // Отключаем всех, кроме админа
    for (const s of io.sockets.sockets.values()) {
      const r = s.data.role;
      if (r && r !== 'admin' && !s.data.isAdmin) {
        s.emit('server-closed');
        s.disconnect(true);
      }
    }
  }
  res.json({ ok: true, closed: !!closed });
});

/* ===== ЗАГРУЗКА ФОТО ===== */
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
app.post('/api/admin/upload', (req, res) => {
  try {
    const { dataUrl } = req.body || {}; if (!dataUrl) return res.status(400).json({ error: 'Нет данных' });
    const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl); if (!m) return res.status(400).json({ error: 'Неверный формат' });
    const ext = m[1].split('/')[1] || 'png'; const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 6 * 1024 * 1024) return res.status(400).json({ error: 'Файл слишком большой' });
    const name = 'up_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    fs.writeFileSync(path.join(UPLOADS_DIR, name), buf);
    res.json({ ok: true, url: '/uploads/' + name });
  } catch (e) { res.status(500).json({ error: 'Ошибка' }); }
});

/* ================= SOCKET.IO ================= */
app.get('/api/info', (_req, res) => res.json({ terminalUrl: `http://${lanIP()}:${PORT}/terminal`, ip: lanIP(), port: PORT }));

let pending = null, pendingTimer = null;
const roomCount = name => io.sockets.adapter.rooms.get(name)?.size || 0;
const onlineDevices = new Set();
function clearPending() { pending = null; if (pendingTimer) clearTimeout(pendingTimer); pendingTimer = null; }

function countCoffee(items) {
  let n = 0;
  (items || []).forEach(it => {
    let cat = it.cat;
    if (!cat) { const p = db.products.find(x => (it.productId && x.id == it.productId) || (it.id && x.id == it.id) || (it.name && x.name === it.name)); if (p) cat = p.cat; }
    if (cat === 'coffee') n += Number(it.qty || it.quantity || 1) || 0;
  });
  return n;
}
function markOrderCancelled(orderId, reason) {
  const o = db.orders.find(x => String(x.id) === String(orderId)); if (!o) return null;
  o.status = 'cancelled'; o.paymentStatus = o.paymentStatus === 'pending' ? 'cancelled' : o.paymentStatus;
  o.cancelReason = reason || 'unknown'; o.cancelledAt = Date.now();
  saveDB(); io.to('pos').emit('orders-updated'); io.to('admin').emit('orders-updated');
  return o;
}

io.use((socket, next) => {
  const ua = socket.handshake.headers['user-agent'] || '';
  const ip = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address || '';
  const key = deviceKey(ip, ua);
  const d = db.devices.find(x => x.key === key);
  if (d && d.blocked) return next(new Error('device blocked'));
  if (db.settings.accessClosed) {
    // Пускаем только админа (проверим по роли после connect)
  }
  socket.data.ip = ip; socket.data.ua = ua; socket.data.deviceKey = key;
  next();
});

io.on('connection', (socket) => {
  onlineDevices.add(socket.data.deviceKey);
  trackDevice(socket.data.ip, socket.data.ua, 'unknown');

  socket.on('role', (role) => {
    socket.data.role = role; socket.join(role);
    const d = trackDevice(socket.data.ip, socket.data.ua, role);
    if (role === 'admin') socket.data.isAdmin = true;

    if (role === 'terminal') {
      io.to('pos').emit('terminal-status', { online: true });
      if (pending) socket.emit('pay-request', pending);
    } else if (role === 'pos') {
      socket.emit('terminal-status', { online: roomCount('terminal') > 0 });
      if (db.activeBreak) socket.emit('break-started', db.activeBreak);
    } else if (role === 'barista') {
      socket.emit('active-orders', db.orders.filter(o => !['done', 'cancelled'].includes(o.status)));
      if (db.activeBreak) socket.emit('break-started', db.activeBreak);
    } else if (role === 'customer') {
      socket.emit('active-orders', db.orders.filter(o => !['done', 'cancelled', 'pending-payment'].includes(o.status)));
      if (db.activeBreak) socket.emit('break-started', db.activeBreak);
    }
    io.to('admin').emit('devices-updated');
  });

  socket.on('scan-start', () => { if (socket.data.role !== 'pos') return; io.to('customer').emit('scan-start'); io.to('pos').emit('scan-started'); });
  socket.on('scan-cancel', () => { if (socket.data.role !== 'pos') return; io.to('customer').emit('scan-cancel'); });
  socket.on('scan-result', (data) => {
    if (socket.data.role !== 'customer') return;
    const code = (data && data.code) || ''; const customer = db.customers.find(c => c.loyaltyCode === code);
    if (customer) { io.to('pos').emit('scan-result', { ok: true, customer }); io.to('customer').emit('scan-result', { ok: true, customer }); }
    else { io.to('pos').emit('scan-result', { ok: false, error: 'Клиент не найден' }); io.to('customer').emit('scan-result', { ok: false, error: 'Клиент не найден' }); }
  });

  socket.on('start-break', (data) => { if (socket.data.role !== 'pos' && socket.data.role !== 'admin') return; const b = { reason: data.reason, duration: data.duration * 60 * 1000, endTime: Date.now() + data.duration * 60 * 1000 }; db.activeBreak = b; saveDB(); io.emit('break-started', b); });
  socket.on('end-break', () => { if (socket.data.role !== 'pos' && socket.data.role !== 'barista') return; db.activeBreak = null; saveDB(); io.emit('break-ended'); });

  socket.on('cart-update', (cartData) => { if (socket.data.role === 'pos') io.to('customer').emit('cart-update', cartData); });

  socket.on('pay-request', (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    if (socket.data.role !== 'pos') return reply({ ok: false });
    if (roomCount('terminal') === 0) return reply({ ok: false, error: 'no-terminal' });
    if (pending) return reply({ ok: false, error: 'busy' });
    const order = { id: getNextOrderId(), customerName: data.customerName || 'Гость', items: data.items || [], total: Number(data.amount) || 0, payment: { method: 'Картой' }, tip: 0, status: 'pending-payment', paymentStatus: 'pending', time: new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }), createdAt: Date.now(), loyaltyId: data.loyaltyId || null, freeCoffeeUsed: !!data.freeCoffeeUsed, cancelReason: null, cancelledAt: null, refund: null };
    db.orders.push(order); saveDB();
    io.to('barista').emit('new-order', order);
    const qrId = 'qr_' + Date.now();
    pending = { id: 'p' + Date.now(), amount: data.amount, orderId: order.id, status: 'awaiting-card', qrId, items: data.items, customerName: data.customerName, loyaltyId: data.loyaltyId, loyaltyAction: data.loyaltyAction, loyaltySpent: data.loyaltySpent, freeCoffeeUsed: !!data.freeCoffeeUsed, baristaName: data.baristaName };
    const coffeeCount = countCoffee(data.items);
    if (coffeeCount >= 4) io.to('customer').emit('coffee-warning', { count: coffeeCount });
    io.to('terminal').emit('pay-request', { id: pending.id, amount: pending.amount, qrId, baristaName: pending.baristaName });
    reply({ ok: true, orderId: order.id });
    pendingTimer = setTimeout(() => { if (pending) { io.to('terminal').emit('pay-cancel', { reason: 'timeout' }); io.to('pos').emit('pay-result', { approved: false, orderId: order.id }); io.to('barista').emit('order-removed', order.id); markOrderCancelled(order.id, 'timeout'); clearPending(); } }, 120000);
  });

  socket.on('pay-cancel-request', () => { if (socket.data.role !== 'pos' || !pending) return; io.to('terminal').emit('pay-cancel', { reason: 'cancelled' }); io.to('pos').emit('pay-result', { approved: false, orderId: pending.orderId }); io.to('barista').emit('order-removed', pending.orderId); markOrderCancelled(pending.orderId, 'pos-cancel'); clearPending(); });

  socket.on('qr-check', (qrId) => { if (pending && pending.qrId === qrId) socket.emit('qr-data', { amount: pending.amount, items: pending.items, customerName: pending.customerName, baristaName: pending.baristaName }); else socket.emit('qr-error', 'Счет не найден'); });

  socket.on('qr-approve', (qrId, tipAmount) => {
    if (!pending || pending.qrId !== qrId) return;
    const p = pending; clearPending(); const finalAmount = p.amount + (tipAmount || 0);
    const i = db.orders.findIndex(o => o.id === p.orderId);
    if (i !== -1) {
      db.orders[i].items = p.items; db.orders[i].status = 'pending'; db.orders[i].paymentStatus = 'paid'; db.orders[i].total = finalAmount; db.orders[i].tip = tipAmount || 0; db.orders[i].payment = { method: 'СБП QR' }; db.orders[i].freeCoffeeUsed = !!p.freeCoffeeUsed; saveDB();
      if (p.loyaltyId) { const c = db.customers.find(x => x.id === p.loyaltyId); if (c) { if (p.loyaltyAction === 'spend' && p.loyaltySpent) c.bonus = Math.max(0, (c.bonus || 0) - p.loyaltySpent); processLoyaltyOrder(db.orders[i], c); } }
      io.to('barista').emit('order-paid', db.orders[i]); io.to('customer').emit('order-paid', db.orders[i]);
    }
    io.to('pos').emit('pay-result', { id: p.id, approved: true, amount: finalAmount, card: 'СБП QR', orderId: p.orderId });
    io.to('terminal').emit('pay-result', { approved: true, amount: finalAmount });
    socket.emit('qr-success');
  });

  socket.on('terminal-event', (data) => {
    if (!pending) return;
    if (data.status === 'approved') {
      const p = pending; clearPending(); const finalAmount = data.amount || p.amount;
      const i = db.orders.findIndex(o => o.id === p.orderId);
      if (i !== -1) {
        db.orders[i].items = p.items; db.orders[i].status = 'pending'; db.orders[i].paymentStatus = 'paid'; db.orders[i].total = finalAmount; db.orders[i].tip = data.tip || 0; db.orders[i].payment = { method: 'Картой', card: data.card || '•••• 4417', rrn: data.rrn || null }; db.orders[i].freeCoffeeUsed = !!p.freeCoffeeUsed; saveDB();
        if (p.loyaltyId) { const c = db.customers.find(x => x.id === p.loyaltyId); if (c) { if (p.loyaltyAction === 'spend' && p.loyaltySpent) c.bonus = Math.max(0, (c.bonus || 0) - p.loyaltySpent); processLoyaltyOrder(db.orders[i], c); } }
        io.to('barista').emit('order-paid', db.orders[i]); io.to('customer').emit('order-paid', db.orders[i]);
      }
      io.to('pos').emit('pay-result', { id: p.id, approved: true, amount: finalAmount, card: data.card, orderId: p.orderId });
      io.to('terminal').emit('pay-result', { approved: true, amount: finalAmount });
    } else if (data.status === 'declined' || data.status === 'cancelled') {
      const p = pending; clearPending(); io.to('terminal').emit('pay-cancel', { reason: data.status }); io.to('pos').emit('pay-result', { id: p.id, approved: false, reason: data.status, orderId: p.orderId }); io.to('barista').emit('order-removed', p.orderId); markOrderCancelled(p.orderId, data.status);
    } else { pending.status = data.status; io.to('pos').emit('pay-status', { status: data.status }); }
  });

  socket.on('barista-cancel-order', (orderId) => {
    if (socket.data.role !== 'barista') return;
    const o = db.orders.find(x => String(x.id) === String(orderId)); if (!o) return;
    const wasPaid = o.status !== 'pending-payment';
    o.status = 'cancelled'; o.cancelReason = 'barista'; o.cancelledAt = Date.now(); saveDB();
    io.to('barista').emit('order-removed', orderId); io.to('pos').emit('order-removed', orderId); io.to('pos').emit('orders-updated'); io.to('admin').emit('orders-updated');
    if (wasPaid) io.to('customer').emit('order-removed', orderId);
    if (pending && pending.orderId === orderId) { io.to('terminal').emit('pay-cancel', { reason: 'cancelled' }); io.to('pos').emit('pay-result', { approved: false, orderId }); clearPending(); }
  });

  socket.on('update-order-status', (data) => {
    const order = db.orders.find(o => o.id === data.id);
    if (order) {
      order.status = data.status; saveDB();
      io.to('barista').emit('order-status-update', order); io.to('customer').emit('order-status-update', order); io.to('pos').emit('order-status-update', order); io.to('pos').emit('orders-updated'); io.to('admin').emit('orders-updated');
      if (data.status === 'done') { socket.emit('order-removed', data.id); io.to('customer').emit('order-done', data.id); }
    }
  });

  socket.on('disconnect', () => {
    onlineDevices.delete(socket.data.deviceKey);
    if (socket.data.role === 'terminal') {
      io.to('pos').emit('terminal-status', { online: roomCount('terminal') > 0 });
      if (pending) { io.to('pos').emit('pay-result', { approved: false, orderId: pending.orderId }); io.to('barista').emit('order-removed', pending.orderId); markOrderCancelled(pending.orderId, 'terminal-disconnected'); clearPending(); }
    }
    io.to('admin').emit('devices-updated');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  processPendingActivations();
  console.log(`\n  ☕  ${db.settings.shopName || 'Coffee POS'} запущен`);
  console.log(`  POS:       http://localhost:${PORT}`);
  console.log(`  Терминал:  http://${lanIP()}:${PORT}/terminal`);
  console.log(`  Клиент:    http://${lanIP()}:${PORT}/customer`);
  console.log(`  Бариста:   http://${lanIP()}:${PORT}/barista`);
  console.log(`  Админка:   http://${lanIP()}:${PORT}/admin\n`);
});