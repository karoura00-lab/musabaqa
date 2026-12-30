// حساب عرض جاهز: ولي أمر + طفلين + جولات خلصت، عشان الصفحة الأولى ما تقولش
// «حساب العرض» وتطلع فاضية. التشغيل: DATABASE_URL=... node scripts/seed.mjs
import crypto from 'node:crypto';
import { q, one, ensureSchema } from '../lib/db.js';
import { pickQuestions } from '../lib/questions.js';

const EMAIL = 'demo@musabaqa.app';
const PASSWORD = 'demo1234';

function hash(password, salt) {
  return new Promise((res, rej) => crypto.scrypt(password, salt, 64, (e, k) => (e ? rej(e) : res(k.toString('hex')))));
}

await ensureSchema();
const salt = crypto.randomBytes(16).toString('hex');
const passwordHash = `${salt}:${await hash(PASSWORD, salt)}`;
const user = await one(
  `INSERT INTO users (email, name, password_hash) VALUES ($1,$2,$3)
   ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash
   RETURNING id`,
  [EMAIL, 'حساب العرض', passwordHash]
);

const kids = [
  { name: 'مريم', age: 8, avatar: '🐼' },
  { name: 'زياد', age: 10, avatar: '🦊' },
];
const runs = [
  { topic: 'math', level: 1, correct: 7, points: 96, streak: 5 },
  { topic: 'arabic', level: 1, correct: 6, points: 84, streak: 4 },
  { topic: 'science', level: 2, correct: 5, points: 66, streak: 3 },
  { topic: 'general', level: 1, correct: 8, points: 112, streak: 8 },
];

for (const k of kids) {
  const exists = await one('SELECT id FROM children WHERE user_id = $1 AND name = $2', [user.id, k.name]);
  const child = exists || await one(
    'INSERT INTO children (user_id, name, age, avatar) VALUES ($1,$2,$3,$4) RETURNING id',
    [user.id, k.name, k.age, k.avatar]
  );
  for (const r of runs) {
    const run = await one(
      `INSERT INTO runs (child_id, topic, level, started_at, ended_at, total, correct, points, best_streak)
       VALUES ($1,$2,$3, now() - ($4 || ' hours')::interval, now() - ($4 || ' hours')::interval + interval '4 minutes', 8, $5, $6, $7)
       RETURNING id`,
      [child.id, r.topic, r.level, String(6 + Math.floor(Math.random() * 60)), r.correct, r.points, r.streak]
    );
    const items = pickQuestions(r.topic, r.level, 8);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const ok = i < r.correct;
      await q(
        `INSERT INTO run_items (id, run_id, idx, topic, prompt, choices, answer, explain, chosen, correct, answered_at, points)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $11)`,
        [crypto.randomUUID(), run.id, i, r.topic, it.q, JSON.stringify(it.c), it.a, it.e,
         ok ? it.a : it.c.find((c) => c !== it.a), ok, ok ? 12 : 0]
      );
    }
  }
}

console.log('seed ok: demo@musabaqa.app / demo1234');
process.exit(0);
