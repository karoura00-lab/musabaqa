// مسابقة API — one serverless router. Signup/signin are public; every other
// route needs a session, and every child-scoped query is filtered by the
// signed-in user's id. Answers and points are computed on the server, so the
// browser can never claim a score it did not earn.
import crypto from 'node:crypto';
import { q, one, ensureSchema } from '../lib/db.js';
import { googleConfigured, authUrl, exchangeCode, redirectUri, GOOGLE_STATE_COOKIE } from '../lib/google.js';
import { TOPICS, LEVELS, QUESTIONS_PER_RUN, pickQuestions, levelTimer } from '../lib/questions.js';
import { adminConfigured, checkPassword, isAdmin, adminCookieValue, ADMIN_COOKIE, COOKIE_ATTRS } from '../lib/admin.js';
import { PLUS_DEFAULTS, PLUS_FEATURES, DURATIONS, premiumActive, plusConfig } from '../lib/plus.js';

const COOKIE = 'msq_session';
const MAX_AGE = 60 * 60 * 24 * 30;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/;

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function fail(res, status, message, field) {
  json(res, status, { error: message, field: field || null });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 20000) reject(new Error('too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('bad json')); }
    });
    req.on('error', reject);
  });
}

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function hashPassword(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key.toString('hex'));
    });
  });
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

function setSession(res, token) {
  res.setHeader('Set-Cookie',
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}

async function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const row = await one(
    `SELECT u.id, u.email, u.name, u.premium, u.premium_since, u.premium_until, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)]
  );
  return row || null;
}

async function ownedChild(userId, childId) {
  const id = Number(childId);
  if (!Number.isInteger(id) || id <= 0) return null;
  return one('SELECT id, name, age, avatar FROM children WHERE id = $1 AND user_id = $2', [id, userId]);
}

function publicQuestion(item) {
  return { id: item.id, idx: item.idx, prompt: item.prompt, choices: item.choices, timer: levelTimer(item.level || 1) };
}

async function newItem(run, idx, topic, level) {
  const bank = pickQuestions(topic, level, 1);
  const item = bank[0];
  const id = crypto.randomUUID();
  await q(
    `INSERT INTO run_items (id, run_id, idx, topic, prompt, choices, answer, explain)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, run.id, idx, topic, item.q, JSON.stringify(item.c), item.a, item.e]
  );
  return { id, idx, prompt: item.q, choices: item.c, level };
}

function scoreRun(correct, total, bestStreak) {
  const pct = total ? Math.round((correct / total) * 100) : 0;
  return { correct, total, score: pct, bestStreak };
}

export default async function handler(req, res) {
  const rawPath = String(req.url || '').split('?')[0];
  const route = rawPath.replace(/^\/api\/?/, '').replace(/\/$/, '');
  const method = req.method || 'GET';
  const url = new URL(req.url || '/', 'http://localhost');

  try {
    await ensureSchema();

    // ------------------------------------------------- دخول موحّد من الـhub
    if (route === 'auth/sso' && method === 'GET') {
      const ssoToken = String(url.searchParams.get('t') || '');
      const nextPath = String(url.searchParams.get('next') || '/');
      if (!ssoToken) return fail(res, 400, 'التوكن ناقص');
      const hub = process.env.HUB_URL || 'https://karoura-apps.vercel.app';
      let info = null;
      try {
        const r = await fetch(`${hub}/api/sso/consume`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ t: ssoToken }),
        });
        if (r.ok) info = await r.json();
      } catch (e) {}
      if (!info || !info.email) return fail(res, 401, 'اللينك ده مش صالح — ادخل من صفحة الحساب تاني');
      const ssoEmail = String(info.email).toLowerCase();
      let ssoUser = await one('SELECT id, email, name FROM users WHERE lower(email) = $1', [ssoEmail]);
      if (!ssoUser) {
        ssoUser = await one(
          `INSERT INTO users (email, name, password_hash) VALUES ($1,$2,NULL)
           ON CONFLICT (email) DO UPDATE SET name = users.name
           RETURNING id, email, name`,
          [ssoEmail, String(info.name || ssoEmail.split('@')[0]).slice(0, 80)]
        );
      }
      const ssoSession = crypto.randomBytes(32).toString('hex');
      const ssoExpires = new Date(Date.now() + MAX_AGE * 1000);
      await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)',
        [hashToken(ssoSession), ssoUser.id, ssoExpires]);
      res.setHeader('Set-Cookie',
        `${COOKIE}=${ssoSession}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
      const safeNext = nextPath.startsWith('/') && !nextPath.startsWith('//') ? nextPath : '/';
      res.statusCode = 302;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Location', safeNext);
      return res.end();
    }


    // ------------------------------------------------- الدخول بحساب جوجل
    if (route === 'auth/google/start' && method === 'GET') {
      if (!googleConfigured()) return fail(res, 503, 'الدخول بجوجل مش مظبوط');
      const state = crypto.randomBytes(16).toString('hex');
      const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
      res.setHeader('Set-Cookie', `${GOOGLE_STATE_COOKIE}=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
      res.statusCode = 302;
      res.setHeader('Location', authUrl(redirectUri(req), state));
      return res.end();
    }

    if (route === 'auth/google/callback' && method === 'GET') {
      if (!googleConfigured()) return fail(res, 503, 'الدخول بجوجل مش مظبوط');
      if (url.searchParams.get('error')) {
        res.statusCode = 302;
        res.setHeader('Location', '/?google=cancelled');
        return res.end();
      }
      const state = String(url.searchParams.get('state') || '');
      const saved = parseCookies(req.headers.cookie)[GOOGLE_STATE_COOKIE] || '';
      if (!state || state !== saved) return fail(res, 400, 'الطلب ده انتهت صلاحيته، جرّب تدخل تاني');
      const code = String(url.searchParams.get('code') || '');
      if (!code) return fail(res, 400, 'جوجل مارجّعش كود');
      let info;
      try {
        info = await exchangeCode(code, redirectUri(req));
      } catch {
        return fail(res, 502, 'جوجل مردّش، جرّب تاني');
      }
      if (!info.sub || !info.email || !info.emailVerified) return fail(res, 400, 'الإيميل ده مش متأكد عند جوجل');
      let user = await one('SELECT id, email, name FROM users WHERE google_sub = $1', [info.sub]);
      if (!user) {
        const byEmail = await one('SELECT id, email, name FROM users WHERE lower(email) = $1', [info.email]);
        if (byEmail) {
          await q('UPDATE users SET google_sub = $1 WHERE id = $2', [info.sub, byEmail.id]);
          user = byEmail;
        } else {
          user = await one(
            `INSERT INTO users (email, name, password_hash, google_sub) VALUES ($1,$2,NULL,$3)
             ON CONFLICT (email) DO UPDATE SET google_sub = EXCLUDED.google_sub
             RETURNING id, email, name`,
            [info.email, info.name || info.email.split('@')[0], info.sub]
          );
        }
      }
      const token = crypto.randomBytes(32).toString('hex');
      const expires = new Date(Date.now() + MAX_AGE * 1000);
      await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)',
        [hashToken(token), user.id, expires]);
      const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
      res.setHeader('Set-Cookie', [
        `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${MAX_AGE}${secure}`,
        `${GOOGLE_STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
      ]);
      res.statusCode = 302;
      res.setHeader('Location', '/#/dashboard');
      return res.end();
    }


    // ------------------------------------------------------------------ admin
    if (route === 'admin/login' && method === 'POST') {
      const body = await readBody(req);
      if (!adminConfigured()) return fail(res, 503, 'صفحة الأدمن مش مظبوطة');
      if (!checkPassword(body.password)) return fail(res, 401, 'الباسورد غلط');
      res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=${adminCookieValue()}; ${COOKIE_ATTRS}`);
      return json(res, 200, { ok: true });
    }

    if (route === 'admin/logout' && method === 'POST') {
      res.setHeader('Set-Cookie', `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      return json(res, 200, { ok: true });
    }

    if (route === 'admin/users' && method === 'GET') {
      if (!isAdmin(req.headers.cookie)) return fail(res, 401, 'محتاج تسجيل دخول الأدمن');
      const totals = await one(`
        SELECT
          (SELECT COUNT(*)::int FROM users) AS users,
          (SELECT COUNT(*)::int FROM users WHERE created_at > now() - interval '7 days') AS new7,
          (SELECT COUNT(*)::int FROM sessions WHERE last_seen > now() - interval '7 days') AS active7,
          (SELECT COUNT(*)::int FROM children) AS children,
          (SELECT COUNT(*)::int FROM runs WHERE ended_at IS NOT NULL) AS runs,
          (SELECT COUNT(*)::int FROM runs WHERE ended_at IS NOT NULL AND started_at > now() - interval '7 days') AS runs7,
          (SELECT COALESCE(SUM(points),0)::int FROM runs) AS points
      `);
      const users = await q(`
        SELECT u.id, u.email, u.name, u.created_at, u.premium, u.premium_until,
               (SELECT MAX(s.last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
               (SELECT COUNT(*)::int FROM children c WHERE c.user_id = u.id) AS children,
               (SELECT COUNT(*)::int FROM runs r JOIN children c ON c.id = r.child_id
                 WHERE c.user_id = u.id AND r.ended_at IS NOT NULL) AS runs,
               (SELECT MAX(r.started_at) FROM runs r JOIN children c ON c.id = r.child_id
                 WHERE c.user_id = u.id) AS last_activity,
               (SELECT COALESCE(SUM(r.points),0)::int FROM runs r JOIN children c ON c.id = r.child_id
                 WHERE c.user_id = u.id) AS points
          FROM users u ORDER BY u.created_at DESC LIMIT 200
      `);
      const byTopic = await q(`
        SELECT topic, COUNT(*)::int AS runs, ROUND(AVG(CASE WHEN total > 0 THEN correct::numeric / total * 100 ELSE 0 END))::int AS avg_score
          FROM runs WHERE ended_at IS NOT NULL GROUP BY topic ORDER BY runs DESC
      `);
      return json(res, 200, {
        totals,
        users: users.map((u) => ({
          id: Number(u.id), email: u.email, name: u.name, created_at: u.created_at,
          last_seen: u.last_seen, last_activity: u.last_activity,
          children: u.children, runs: u.runs, points: u.points,
          premium: premiumActive(u), premium_until: u.premium_until,
        })),
        byTopic,
      });
    }


    // ------------------------------------------------------- أدمن: طلبات بلس
    if (route === 'admin/plus' && method === 'GET') {
      if (!isAdmin(req.headers.cookie)) return fail(res, 401, 'ادخل بكلمة السر الأول');
      const status = ['pending', 'active', 'rejected', 'all'].includes(String(url.searchParams.get('status')))
        ? String(url.searchParams.get('status')) : 'pending';
      const rows = await q(
        `SELECT p.id, p.email, p.amount, p.reference, p.receipt IS NOT NULL AS has_receipt, p.status,
                p.sender_name, p.sender_phone,
                p.duration, p.created_at, p.decided_at, u.premium, u.premium_until
           FROM plus_requests p JOIN users u ON u.id = p.user_id
          ${status === 'all' ? '' : 'WHERE p.status = $1'}
          ORDER BY p.created_at DESC LIMIT 200`, status === 'all' ? [] : [status]);
      const counts = await q(`SELECT status, COUNT(*)::int AS n FROM plus_requests GROUP BY status`);
      return json(res, 200, {
        status,
        counts: counts.reduce((a, r) => ({ ...a, [r.status]: r.n }), {}),
        requests: rows.map((r) => ({
          id: Number(r.id), email: r.email, amount: Number(r.amount),
          reference: r.reference, hasReceipt: !!r.has_receipt, status: r.status,
          senderName: r.sender_name, senderPhone: r.sender_phone,
          duration: r.duration, createdAt: r.created_at, decidedAt: r.decided_at,
          premium: premiumActive(r), premiumUntil: r.premium_until,
        })),
      });
    }

    if (route === 'admin/plus/receipt' && method === 'GET') {
      if (!isAdmin(req.headers.cookie)) return fail(res, 401, 'ادخل بكلمة السر الأول');
      const id = Number(url.searchParams.get('id'));
      const row = await one('SELECT receipt FROM plus_requests WHERE id = $1', [id]);
      if (!row || !row.receipt) return fail(res, 404, 'مفيش صورة');
      const m = /^data:(image\/[a-z]+);base64,(.*)$/.exec(row.receipt);
      if (!m) return fail(res, 404, 'صورة غير صالحة');
      res.statusCode = 200;
      res.setHeader('Content-Type', m[1]);
      res.setHeader('Cache-Control', 'no-store');
      return res.end(Buffer.from(m[2], 'base64'));
    }

    if (route === 'admin/plus/decide' && method === 'POST') {
      if (!isAdmin(req.headers.cookie)) return fail(res, 401, 'ادخل بكلمة السر الأول');
      const b = await readBody(req);
      const id = Number(b.id);
      const action = b.action === 'activate' ? 'activate' : b.action === 'reject' ? 'reject' : null;
      if (!id || !action) return fail(res, 400, 'طلب غير مكتمل');
      const duration = Object.prototype.hasOwnProperty.call(DURATIONS, String(b.duration)) ? String(b.duration) : 'month';
      const row = await one('SELECT id, user_id, status FROM plus_requests WHERE id = $1', [id]);
      if (!row) return fail(res, 404, 'الطلب مش موجود');
      if (action === 'activate') {
        const interval = DURATIONS[duration];
        if (interval) {
          await q(
            `UPDATE users SET premium = true,
                    premium_since = COALESCE(premium_since, now()),
                    premium_until = GREATEST(COALESCE(premium_until, now()), now()) + interval '${interval}'
              WHERE id = $1`, [row.user_id]);
        } else {
          await q(`UPDATE users SET premium = true, premium_since = COALESCE(premium_since, now()), premium_until = NULL WHERE id = $1`, [row.user_id]);
        }
        await q(`UPDATE plus_requests SET status = 'active', duration = $2, decided_at = now() WHERE id = $1`, [id, duration]);
      } else {
        await q(`UPDATE plus_requests SET status = 'rejected', decided_at = now() WHERE id = $1`, [id]);
      }
      const u = await one('SELECT premium, premium_until FROM users WHERE id = $1', [row.user_id]);
      return json(res, 200, { ok: true, id, status: action === 'activate' ? 'active' : 'rejected', premium: premiumActive(u), premiumUntil: u.premium_until });
    }

    if (route === 'admin/settings' && method === 'GET') {
      if (!isAdmin(req.headers.cookie)) return fail(res, 401, 'ادخل بكلمة السر الأول');
      const cfg = await plusConfig(q);
      return json(res, 200, { plus: cfg });
    }

    if (route === 'admin/settings' && method === 'POST') {
      if (!isAdmin(req.headers.cookie)) return fail(res, 401, 'ادخل بكلمة السر الأول');
      const b = await readBody(req);
      const price = Number(b.price);
      if (!Number.isFinite(price) || price < 0 || price > 100000) return fail(res, 400, 'السعر مش منطقي');
      const payUrl = String(b.payUrl || '').trim();
      if (payUrl && !/^https?:\/\//.test(payUrl)) return fail(res, 400, 'لينك الدفع لازم يبدأ بـ http');
      await q(`INSERT INTO app_settings (key, value) VALUES ('plus_price', $1)
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [String(Math.round(price))]);
      if (payUrl) {
        await q(`INSERT INTO app_settings (key, value) VALUES ('plus_pay_url', $1)
                 ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [payUrl]);
      }
      return json(res, 200, { ok: true, plus: await plusConfig(q) });
    }

    // ------------------------------------------------------------------- auth
    if (route === 'signup' && method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const name = String(body.name || '').trim();
      const password = String(body.password || '');
      if (!EMAIL_RE.test(email)) return fail(res, 400, 'اكتب إيميل صحيح', 'email');
      if (name.length < 2) return fail(res, 400, 'اكتب اسمك', 'name');
      if (password.length < 8) return fail(res, 400, 'الباسورد لازم ٨ حروف على الأقل', 'password');
      const exists = await one('SELECT id FROM users WHERE email = $1', [email]);
      if (exists) return fail(res, 409, 'الإيميل ده متسجل قبل كده', 'email');
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = `${salt}:${await hashPassword(password, salt)}`;
      const user = await one(
        'INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3) RETURNING id, email, name',
        [email, name, passwordHash]
      );
      const token = crypto.randomBytes(32).toString('hex');
      await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)',
        [hashToken(token), user.id, new Date(Date.now() + MAX_AGE * 1000)]);
      setSession(res, token);
      return json(res, 201, { user: { id: Number(user.id), email: user.email, name: user.name } });
    }

    if (route === 'signin' && method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      const user = await one('SELECT id, email, name, password_hash FROM users WHERE email = $1', [email]);
      if (!user) return fail(res, 401, 'الإيميل أو الباسورد غلط');
      if (!user.password_hash) return fail(res, 401, 'الإيميل ده متسجل بجوجل — ادخل بجوجل');
      const [salt, stored] = String(user.password_hash).split(':');
      if (!safeEqual(await hashPassword(password, salt), stored)) return fail(res, 401, 'الإيميل أو الباسورد غلط');
      const token = crypto.randomBytes(32).toString('hex');
      await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)',
        [hashToken(token), user.id, new Date(Date.now() + MAX_AGE * 1000)]);
      setSession(res, token);
      return json(res, 200, { user: { id: Number(user.id), email: user.email, name: user.name } });
    }

    const user = await currentUser(req);

    if (route === 'signout' && method === 'POST') {
      const token = parseCookies(req.headers.cookie)[COOKIE];
      if (token) await q('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
      res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
      return json(res, 200, { ok: true });
    }

    if (!user) return fail(res, 401, 'لازم تسجل الدخول الأول');

    if (route === 'me' && method === 'GET') {
      await q('UPDATE sessions SET last_seen = now() WHERE token_hash = $1',
        [hashToken(parseCookies(req.headers.cookie)[COOKIE] || '')]);
      return json(res, 200, { user: { id: Number(user.id), email: user.email, name: user.name } });
    }

    // --------------------------------------------------------------- children
    if (route === 'children' && method === 'GET') {
      const rows = await q(
        `SELECT c.id, c.name, c.age, c.avatar,
                (SELECT COUNT(*)::int FROM runs r WHERE r.child_id = c.id AND r.ended_at IS NOT NULL) AS runs,
                (SELECT COALESCE(SUM(r.points),0)::int FROM runs r WHERE r.child_id = c.id) AS points,
                (SELECT COALESCE(MAX(CASE WHEN r.total > 0 THEN ROUND(r.correct::numeric / r.total * 100) ELSE 0 END),0)::int
                   FROM runs r WHERE r.child_id = c.id AND r.ended_at IS NOT NULL) AS best
           FROM children c WHERE c.user_id = $1 ORDER BY c.created_at ASC`,
        [user.id]
      );
      return json(res, 200, {
        children: rows.map((r) => ({
          id: Number(r.id), name: r.name, age: r.age, avatar: r.avatar,
          runs: r.runs, points: r.points, best: r.best,
        })),
      });
    }

    if (route === 'children' && method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const age = body.age === '' || body.age == null ? null : Number(body.age);
      const avatar = String(body.avatar || '🦉').slice(0, 4);
      if (name.length < 2) return fail(res, 400, 'اكتب اسم الطفل', 'name');
      if (age !== null && (!Number.isInteger(age) || age < 5 || age > 15)) {
        return fail(res, 400, 'السن لازم يكون بين ٥ و١٥', 'age');
      }
      const row = await one(
        'INSERT INTO children (user_id, name, age, avatar) VALUES ($1,$2,$3,$4) RETURNING id, name, age, avatar',
        [user.id, name, age, avatar]
      );
      return json(res, 201, { child: { id: Number(row.id), name: row.name, age: row.age, avatar: row.avatar } });
    }

    // ---------------------------------------------------------------- topics

    // ------------------------------------------------------------- مسابقة بلس
    if (route === 'plus/state' && method === 'GET') {
      const cfg = await plusConfig(q);
      const premium = premiumActive(user);
      const pending = await one(
        `SELECT id, status, amount, reference, created_at AS "createdAt"
           FROM plus_requests WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [user.id]);
      const today = await one(
        `SELECT COUNT(*)::int AS n FROM runs r JOIN children c ON c.id = r.child_id
          WHERE c.user_id = $1 AND r.started_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Cairo')`, [user.id]);
      return json(res, 200, {
        premium,
        premiumSince: user.premium_since,
        premiumUntil: user.premium_until,
        price: cfg.price,
        payUrl: cfg.payUrl,
        payHandle: cfg.payHandle,
        features: PLUS_FEATURES,
        freeRunsPerDay: cfg.freeRunsPerDay,
        runsToday: today.n,
        runsLeft: premium ? null : Math.max(0, cfg.freeRunsPerDay - today.n),
        pending: pending || null,
      });
    }

    if (route === 'plus/request' && method === 'POST') {
      if (premiumActive(user)) return fail(res, 409, 'حسابك بلس بالفعل');
      const cfg = await plusConfig(q);
      const b = await readBody(req);
      const reference = String(b.reference || '').trim().slice(0, 120);
      const senderName = String(b.senderName || '').trim().slice(0, 80);
      const senderPhone = String(b.senderPhone || '').replace(/[^0-9+]/g, '').slice(0, 20);
      if (senderName.length < 3) return fail(res, 400, 'اكتب الاسم اللي حوّلت بيه', 'senderName');
      if (senderPhone.replace(/\D/g, '').length < 8) return fail(res, 400, 'اكتب رقم الموبايل اللي حوّلت منه', 'senderPhone');

      const receipt = typeof b.receipt === 'string' ? b.receipt : '';
      if (!reference && !receipt) return fail(res, 400, 'اكتب رقم العملية أو ارفع صورة الإيصال');
      if (receipt && !/^data:image\/(png|jpeg|jpg|webp);base64,/.test(receipt)) {
        return fail(res, 400, 'الملف لازم يكون صورة إيصال');
      }
      if (receipt.length > 900000) return fail(res, 413, 'الصورة كبيرة — صوّرها تاني بجودة أقل');
      const already = await one(`SELECT id FROM plus_requests WHERE user_id = $1 AND status = 'pending'`, [user.id]);
      if (already) return fail(res, 409, 'عندك طلب مستني التفعيل بالفعل');
      const row = await one(
        `INSERT INTO plus_requests (user_id, email, amount, reference, receipt, sender_name, sender_phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
        [user.id, user.email, cfg.price, reference || null, receipt || null, senderName, senderPhone]);
      return json(res, 201, { ok: true, request: { id: Number(row.id), status: 'pending', createdAt: row.created_at } });
    }

    if (route === 'topics' && method === 'GET') {
      return json(res, 200, {
        topics: TOPICS.map((t) => ({ ...t, levels: LEVELS.map((l) => ({ ...l })), perRun: QUESTIONS_PER_RUN })),
      });
    }

    // ------------------------------------------------------------------ quiz
    if (route === 'quiz/start' && method === 'POST') {
      const body = await readBody(req);
      const child = await ownedChild(user.id, body.childId);
      if (!child) return fail(res, 404, 'الطفل ده مش موجود');
      const topic = String(body.topic || '');
      if (!TOPICS.some((t) => t.id === topic)) return fail(res, 400, 'الموضوع ده مش موجود', 'topic');
      const level = Number(body.level);
      if (!LEVELS.some((l) => l.n === level)) return fail(res, 400, 'المستوى ده مش موجود', 'level');

      // حدود الخطة المجانية: ٣ مسابقات في اليوم، المستوى الصعب و«حساب سريع» لبلس.
      if (!premiumActive(user)) {
        const cfg = await plusConfig(q);
        const t = TOPICS.find((x) => x.id === topic);
        if (t && t.plus) return json(res, 402, { error: 'الموضوع ده في مسابقة بلس', plus: true });
        if (level === 3) return json(res, 402, { error: 'المستوى الصعب في مسابقة بلس', plus: true });
        const used = await one(
          `SELECT COUNT(*)::int AS n FROM runs r JOIN children c ON c.id = r.child_id
            WHERE c.user_id = $1 AND r.started_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Cairo')`, [user.id]);
        if (used.n >= cfg.freeRunsPerDay) {
          return json(res, 402, { error: 'خلصت مسابقاتك المجانية النهاردة', plus: true, used: used.n, limit: cfg.freeRunsPerDay });
        }
      }

      const run = await one(
        'INSERT INTO runs (child_id, topic, level) VALUES ($1,$2,$3) RETURNING id, topic, level, started_at',
        [child.id, topic, level]
      );
      const first = await newItem(run, 0, topic, level);
      return json(res, 200, {
        run: { id: Number(run.id), topic, level, total: QUESTIONS_PER_RUN, timer: levelTimer(level) },
        question: { id: first.id, idx: 0, prompt: first.prompt, choices: first.choices },
      });
    }

    if (route === 'quiz/answer' && method === 'POST') {
      const body = await readBody(req);
      const itemId = String(body.itemId || '');
      const choice = String(body.choice || '');
      const item = await one(
        `SELECT i.id, i.run_id, i.idx, i.answer, i.explain, i.choices, i.served_at, i.answered_at,
                r.child_id, r.topic, r.level, r.total, r.correct, r.best_streak
           FROM run_items i JOIN runs r ON r.id = i.run_id
          WHERE i.id = $1`, [itemId]
      );
      if (!item) return fail(res, 404, 'السؤال ده مش موجود');
      const child = await ownedChild(user.id, item.child_id);
      if (!child) return fail(res, 404, 'السؤال ده مش موجود');
      if (item.answered_at) return fail(res, 409, 'السؤال ده اتجاوب خلاص');

      const choices = Array.isArray(item.choices) ? item.choices : JSON.parse(item.choices || '[]');
      const timedOut = choice === '';
      if (!timedOut && !choices.includes(choice)) return fail(res, 400, 'اختيار غير معروف');

      const correct = !timedOut && choice === item.answer;
      const timer = levelTimer(item.level);
      const elapsed = Math.max(0, (Date.now() - new Date(item.served_at).getTime()) / 1000);
      const left = Math.max(0, timer - elapsed);

      // streak: count consecutive correct answers so far in this run
      const prevItems = await q(
        'SELECT correct FROM run_items WHERE run_id = $1 AND answered_at IS NOT NULL ORDER BY idx DESC',
        [item.run_id]
      );
      let streak = correct ? 1 : 0;
      if (correct) {
        for (const p of prevItems) { if (p.correct) streak++; else break; }
      }
      const streakBonus = correct ? Math.min(streak, 5) * 2 : 0;
      const timeBonus = correct ? Math.max(0, Math.min(5, Math.round((left / timer) * 5))) : 0;
      const points = correct ? 10 + streakBonus + timeBonus : 0;

      await q(
        'UPDATE run_items SET chosen = $2, correct = $3, answered_at = now(), points = $4 WHERE id = $1',
        [item.id, choice, correct, points]
      );

      const answeredCount = Number(item.idx) + 1;
      let next = null;
      if (answeredCount < QUESTIONS_PER_RUN) {
        next = await newItem({ id: item.run_id }, answeredCount, item.topic, item.level);
        next = { id: next.id, idx: next.idx, prompt: next.prompt, choices: next.choices };
      }

      return json(res, 200, {
        correct,
        answer: item.answer,
        explain: item.explain,
        points,
        streak: correct ? streak : 0,
        streakBonus,
        timeBonus,
        next,
        remaining: Math.max(0, QUESTIONS_PER_RUN - answeredCount),
      });
    }

    if (route === 'quiz/finish' && method === 'POST') {
      const body = await readBody(req);
      const runId = Number(body.runId);
      const run = await one('SELECT id, child_id, topic, level, ended_at FROM runs WHERE id = $1', [runId]);
      if (!run) return fail(res, 404, 'الجولة دي مش موجودة');
      const child = await ownedChild(user.id, run.child_id);
      if (!child) return fail(res, 404, 'الجولة دي مش موجودة');

      const items = await q(
        `SELECT idx, prompt, choices, answer, explain, chosen, correct, points, answered_at
           FROM run_items WHERE run_id = $1 ORDER BY idx`, [runId]
      );
      const answered = items.filter((i) => i.answered_at !== null);
      const correct = answered.filter((i) => i.correct).length;
      const points = items.reduce((s, i) => s + Number(i.points || 0), 0);

      let bestStreak = 0, cur = 0;
      for (const i of answered) { if (i.correct) { cur++; bestStreak = Math.max(bestStreak, cur); } else cur = 0; }

      if (!run.ended_at) {
        await q(
          'UPDATE runs SET ended_at = now(), total = $2, correct = $3, points = $4, best_streak = $5 WHERE id = $1',
          [runId, answered.length, correct, points, bestStreak]
        );
      }

      const prevBest = await one(
        `SELECT COALESCE(MAX(CASE WHEN total > 0 THEN ROUND(correct::numeric / total * 100) ELSE 0 END),0)::int AS best
           FROM runs WHERE child_id = $1 AND topic = $2 AND ended_at IS NOT NULL AND id <> $3`,
        [child.id, run.topic, runId]
      );
      const score = answered.length ? Math.round((correct / answered.length) * 100) : 0;

      return json(res, 200, {
        result: {
          ...scoreRun(correct, answered.length, bestStreak),
          points,
          topic: run.topic,
          level: run.level,
          child: { id: Number(child.id), name: child.name, avatar: child.avatar },
          isBest: score > (prevBest ? prevBest.best : 0),
          review: items.map((i) => ({
            idx: i.idx, prompt: i.prompt, choices: i.choices, answer: i.answer,
            chosen: i.chosen, correct: i.correct, explain: i.explain, points: i.points,
          })),
        },
      });
    }

    // -------------------------------------------------------------- progress
    const progress = route.match(/^children\/(\d+)\/progress$/);
    if (progress && method === 'GET') {
      const child = await ownedChild(user.id, progress[1]);
      if (!child) return fail(res, 404, 'الطفل ده مش موجود');
      const byTopic = await q(
        `SELECT topic,
                COUNT(*)::int AS runs,
                COALESCE(MAX(CASE WHEN total > 0 THEN ROUND(correct::numeric / total * 100) ELSE 0 END),0)::int AS best,
                COALESCE(ROUND(AVG(CASE WHEN total > 0 THEN correct::numeric / total * 100 ELSE 0 END)),0)::int AS avg,
                COALESCE(SUM(points),0)::int AS points
           FROM runs WHERE child_id = $1 AND ended_at IS NOT NULL GROUP BY topic`, [child.id]);
      const recent = await q(
        `SELECT id, topic, level, started_at, total, correct, points,
                CASE WHEN total > 0 THEN ROUND(correct::numeric / total * 100) ELSE 0 END::int AS score
           FROM runs WHERE child_id = $1 AND ended_at IS NOT NULL ORDER BY started_at DESC LIMIT 10`, [child.id]);
      const totals = await one(
        `SELECT COUNT(*)::int AS runs, COALESCE(SUM(points),0)::int AS points,
                COALESCE(SUM(correct),0)::int AS correct, COALESCE(SUM(total),0)::int AS total
           FROM runs WHERE child_id = $1 AND ended_at IS NOT NULL`, [child.id]);
      const days = await q(
        `SELECT to_char(date_trunc('day', started_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
           FROM runs WHERE child_id = $1 AND ended_at IS NOT NULL AND started_at > now() - interval '60 days'
          GROUP BY 1 ORDER BY 1 DESC LIMIT 60`, [child.id]);
      const daySet = new Set(days.map((d) => d.day));
      let streak = 0;
      for (let i = 0; i < 60; i++) {
        const key = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
        if (daySet.has(key)) streak++;
        else if (i > 0) break;
      }
      return json(res, 200, {
        child: { id: Number(child.id), name: child.name, age: child.age, avatar: child.avatar },
        byTopic: byTopic.map((t) => ({ topic: t.topic, runs: t.runs, best: t.best, avg: t.avg, points: t.points })),
        recent: recent.map((r) => ({
          id: Number(r.id), topic: r.topic, level: r.level, startedAt: r.started_at,
          total: r.total, correct: r.correct, points: r.points, score: r.score,
        })),
        totals: { runs: totals.runs, points: totals.points, correct: totals.correct, total: totals.total },
        streak,
      });
    }

    // ------------------------------------------------------- family standings
    if (route === 'family' && method === 'GET') {
      const rows = await q(
        `SELECT c.id, c.name, c.avatar,
                COALESCE(SUM(r.points),0)::int AS points,
                COUNT(r.id)::int AS runs,
                COALESCE(MAX(CASE WHEN r.total > 0 THEN ROUND(r.correct::numeric / r.total * 100) ELSE 0 END),0)::int AS best
           FROM children c LEFT JOIN runs r ON r.child_id = c.id AND r.ended_at IS NOT NULL
          WHERE c.user_id = $1 GROUP BY c.id ORDER BY points DESC, best DESC`, [user.id]);
      const topics = await q(
        `SELECT r.child_id, r.topic,
                COALESCE(MAX(CASE WHEN r.total > 0 THEN ROUND(r.correct::numeric / r.total * 100) ELSE 0 END),0)::int AS best
           FROM runs r JOIN children c ON c.id = r.child_id
          WHERE c.user_id = $1 AND r.ended_at IS NOT NULL GROUP BY r.child_id, r.topic`, [user.id]);
      return json(res, 200, {
        standings: rows.map((r) => ({
          id: Number(r.id), name: r.name, avatar: r.avatar,
          points: r.points, runs: r.runs, best: r.best,
          topics: topics.filter((t) => Number(t.child_id) === Number(r.id))
            .map((t) => ({ topic: t.topic, best: t.best })),
        })),
      });
    }

    return fail(res, 404, 'المسار ده مش موجود');
  } catch (err) {
    const message = err && err.message ? err.message : 'خطأ غير متوقع';
    if (message === 'bad json') return fail(res, 400, 'البيانات مش مقروءة');
    console.error('api error', route, message);
    return fail(res, 500, 'حصل خطأ في السيرفر');
  }
}
