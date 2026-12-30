// مسابقة API — one serverless router. Signup/signin are public; every other
// route needs a session, and every child-scoped query is filtered by the
// signed-in user's id. Answers and points are computed on the server, so the
// browser can never claim a score it did not earn.
import crypto from 'node:crypto';
import { q, one, ensureSchema } from '../lib/db.js';
import { TOPICS, LEVELS, QUESTIONS_PER_RUN, pickQuestions, levelTimer } from '../lib/questions.js';
import { adminConfigured, checkPassword, isAdmin, adminCookieValue, ADMIN_COOKIE, COOKIE_ATTRS } from '../lib/admin.js';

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
    `SELECT u.id, u.email, u.name, s.expires_at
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

  try {
    await ensureSchema();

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
        SELECT u.id, u.email, u.name, u.created_at,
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
        })),
        byTopic,
      });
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
