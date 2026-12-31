// مسابقة frontend: a hash router and views, no framework, no build step.
const view = document.getElementById('view');
const toastEl = document.getElementById('toast');

const state = {
  user: null,
  children: [],
  topics: [],
  child: null,     // active child object
  run: null,       // { id, topic, level, total, timer, question, index, points, streak, startedAt }
  timer: null,
  remaining: 0,
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

// ---------------------------------------------- لمسات بلس: ناعمة ومحدودة
// قاعدة: مشترك ميشوفش حاجة. اللي شاف رسالة النهاردة وضغط «مش دلوقتي» مش هتظهرله تاني النهاردة.
// وفي الجلسة الواحدة رسالة واحدة بالكتير.
const plusMoment = { info: null, shownThisSession: false };
const dayKey = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const readFlag = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const writeFlag = (k, v) => { try { localStorage.setItem(k, v); } catch { /* وضع خاص */ } };
const plusDismissedToday = () => readFlag('msq_plus_off') === dayKey();
function dismissPlusToday() { writeFlag('msq_plus_off', dayKey()); plusMoment.shownThisSession = true; }
async function plusInfo() {
  if (!plusMoment.info) {
    try { plusMoment.info = await api('plus/state'); } catch { plusMoment.info = { premium: true }; }
  }
  return plusMoment.info;
}
async function canUpsell() {
  const p = await plusInfo();
  return !p.premium && !plusDismissedToday() && !plusMoment.shownThisSession;
}
function plusOfferLine(p) {
  return `مسابقات بلا حد بدل ${num(p.freeRunsPerDay)} في اليوم، والمستوى الصعب، وموضوع «حساب سريع»`;
}

function upsellSheet({ title, body, note }) {
  if (document.getElementById('upsell')) return;
  plusMoment.shownThisSession = true;
  const el = document.createElement('div');
  el.id = 'upsell';
  el.className = 'upsell';
  el.innerHTML = `<div class="upsellCard" role="dialog" aria-modal="true" aria-label="مسابقة بلس">
      <h2>${esc(title)}</h2>
      <p>${esc(body)}</p>
      ${note ? `<p class="small muted">${esc(note)}</p>` : ''}
      <div class="upsellBtns">
        <a class="btn gold" href="#/plus" id="upsellGo">اعرف عن Plus</a>
        <button class="btn ghost" id="upsellNo" type="button">مش دلوقتي</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  el.querySelector('#upsellNo').addEventListener('click', () => { dismissPlusToday(); el.remove(); });
  el.querySelector('#upsellGo').addEventListener('click', () => el.remove());
}

// ---------------------------------------------------------------- أصوات اللعب
// ملفات صغيرة جوه التطبيق (تشتغل أوفلاين). بنستخدم عناصر Audio عادية — مش WebAudio —
// عشان الموبايل في الوضع الصامت يفضل صامت، من غير ما نعمل حاجة "بالعافية".
const SFX = {
  correct: '/sfx/correct.mp3',
  wrong: '/sfx/wrong.mp3',
  good: '/sfx/result-good.mp3',
  mid: '/sfx/result-mid.mp3',
};
const sfxOn = () => { try { return localStorage.getItem('msq_sfx') !== '0'; } catch { return true; } };
const sfxCache = {};
function playSfx(name) {
  if (!sfxOn()) return;
  try {
    const a = sfxCache[name] || (sfxCache[name] = new Audio(SFX[name]));
    a.currentTime = 0;
    a.volume = 0.9;
    const p = a.play();
    if (p && p.catch) p.catch(() => { /* المتصفح منع التشغيل أو الجهاز صامت */ });
  } catch { /* مفيش صوت؟ مش مشكلة */ }
}
function setSfx(on) {
  try { localStorage.setItem('msq_sfx', on ? '1' : '0'); } catch { /* وضع خاص */ }
  document.querySelectorAll('[data-sfx]').forEach((b) => {
    b.textContent = on ? '🔊' : '🔇';
    b.setAttribute('aria-label', on ? 'الصوت شغال — اضغط للكتم' : 'الصوت مكتوم — اضغط للتشغيل');
    b.setAttribute('aria-pressed', on ? 'false' : 'true');
  });
}
function wireSfxButtons() {
  document.querySelectorAll('[data-sfx]').forEach((b) => {
    if (b.dataset.wired) return;
    b.dataset.wired = '1';
    b.addEventListener('click', () => setSfx(!sfxOn()));
  });
  setSfx(sfxOn());
}

async function api(path, opts = {}) {
  const res = await fetch('/api/' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  if (!res.ok) {
    const err = new Error((data && data.error) || 'حصل خطأ');
    err.field = data && data.field;
    err.status = res.status;
    err.data = data || null;
    throw err;
  }
  return data;
}

const topicMeta = (id) => state.topics.find((t) => t.id === id) || { id, name: id, emoji: '❓' };
const levelName = (n) => (n === 3 ? 'صعب' : n === 2 ? 'متوسط' : 'سهل');
const num = (n) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

// ---------------------------------------------------------------- auth views
function viewLanding() {
  view.innerHTML = `
    <h1>أسئلة وتحدي، وكل إجابة ليها شرح</h1>
    <p class="lede">مسابقة بتخلي الطفل يختار الموضوع والمستوى، ويجاوب في وقت محدود، ويجمع نقاط.
      وفي الآخر يشوف الإجابة الصح وليه.</p>
    <div class="card">
      <h2>دخول ولي الأمر</h2>
      <form id="signinForm">
        <div class="field"><label for="email">الإيميل</label>
          <input id="email" name="email" type="email" autocomplete="username" required placeholder="name@example.com"></div>
        <div class="field"><label for="password">الباسورد</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required></div>
        <p class="err" id="err"></p>
        <button class="btn" type="submit">ادخل</button>
      </form>
      <hr class="sep">
            <a class="btn ghost" href="/api/auth/google/start" style="display:block;text-align:center;margin:10px 0">الدخول بحساب جوجل</a>
            <a class="btn ghost" href="https://karoura-apps.vercel.app/?app=musabaqa" style="display:block;text-align:center;margin:10px 0">دخول بحساب واحد لكل التطبيقات</a>
<p class="muted">ما عندكش حساب؟ <a href="#/signup">اعمل حساب جديد</a></p>
      <p class="muted">عايز تجرّب بسرعة؟ حساب العرض <bdi><b>demo@musabaqa.app</b></bdi> وكلمة السر <bdi><b>demo1234</b></bdi></p>
    </div>`;

  document.getElementById('signinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const data = await api('signin', { method: 'POST', body: { email: e.target.email.value, password: e.target.password.value } });
      state.user = data.user;
      location.hash = '#/dashboard';
    } catch (err) {
      document.getElementById('err').textContent = err.message;
    } finally { btn.disabled = false; }
  });
}

function viewSignup() {
  view.innerHTML = `
    <h1>حساب جديد</h1>
    <p class="lede">حساب واحد ليك، وتحت منه كل عيالك لوحدهم، وكل طفل ليه نتايجه.</p>
    <div class="card">
      <form id="signupForm">
        <div class="field"><label for="name">اسمك</label><input id="name" required autocomplete="name"></div>
        <div class="field"><label for="email">الإيميل</label><input id="email" type="email" required autocomplete="username"></div>
        <div class="field"><label for="password">الباسورد (٨ حروف على الأقل)</label>
          <input id="password" type="password" required minlength="8" autocomplete="new-password"></div>
        <p class="err" id="err"></p>
        <button class="btn" type="submit">اعمل الحساب</button>
      </form>
      <hr class="sep">
      <p class="muted">عندك حساب؟ <a href="#/">ادخل من هنا</a></p>
    </div>`;

  document.getElementById('signupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      const data = await api('signup', { method: 'POST', body: { name: e.target.name.value, email: e.target.email.value, password: e.target.password.value } });
      state.user = data.user;
      location.hash = '#/dashboard';
    } catch (err) {
      document.getElementById('err').textContent = err.message;
    } finally { btn.disabled = false; }
  });
}

// ------------------------------------------------------------- parent views
function kidRow(c) {
  return `
    <div class="kid">
      <div class="av">${esc(c.avatar || (c.name || '؟').trim().charAt(0))}</div>
      <div class="who">
        <b>${esc(c.name)}</b>
        <span class="muted">${num(c.points)} نقطة · ${num(c.runs)} جولة · أفضل نتيجة ${num(c.best)}%</span>
      </div>
      <div class="kidBtns">
        <a class="btn gold small" href="#/play/${c.id}">العب</a>
        <a class="btn ghost small" href="#/child/${c.id}">التقدّم</a>
      </div>
    </div>`;
}

async function viewDashboard() {
  view.innerHTML = `<div class="loading">بنجهّز لوحتك…</div>`;
  const data = await api('children');
  state.children = data.children;
  const list = data.children.length
    ? data.children.map(kidRow).join('')
    : `<div class="empty"><span class="big">🦉</span>لسه مفيش أطفال على الحساب.
        <br>أضف طفل واحد وابدأ أول مسابقة.</div>`;

  view.innerHTML = `
    <h1>أهلاً ${esc(state.user.name)}</h1>
    <p class="lede">اختار طفل، وبعدها اختار الموضوع والمستوى.</p>
    <div class="card">
      <h2>عيالك</h2>
      ${list}
    </div>
    <div class="card">
      <h2>أضف طفل</h2>
      <form id="childForm">
        <div class="field"><label for="cname">الاسم</label><input id="cname" required placeholder="اسم الطفل"></div>
        <div class="field"><label for="cage">السن</label>
          <select id="cage">
            <option value="6">٦ سنين</option><option value="7">٧ سنين</option>
            <option value="8" selected>٨ سنين</option><option value="9">٩ سنين</option>
            <option value="10">١٠ سنين</option><option value="11">١١ سنة</option>
            <option value="12">١٢ سنة</option><option value="13">١٣ سنة</option>
            <option value="14">١٤ سنة</option><option value="15">١٥ سنة</option>
          </select></div>
        <div class="field"><label for="cav">الشكل</label>
          <select id="cav">
            <option value="🦉">🦉 بومة</option><option value="🦊">🦊 تعلب</option>
            <option value="🐼">🐼 باندا</option><option value="🐯">🐯 نمر</option>
            <option value="🦁">🦁 أسد</option><option value="🐨">🐨 كوالا</option>
          </select></div>
        <p class="err" id="err"></p>
        <button class="btn gold" type="submit">أضف</button>
      </form>
    </div>
    <div class="card" id="plusCard">
      <h2>مسابقة بلس</h2>
      <p class="muted" id="plusLine">مسابقات بلا حد، المستوى الصعب، وموضوع «حساب سريع».</p>
      <a class="btn gold" href="#/plus" id="plusBtn">اعرف بلس</a>
    </div>
    <div class="row">
      <a class="btn ghost" href="#/family">ترتيب العيلة</a>
      <button class="btn ghost" id="signout">خروج</button>
    </div>`;

  api('plus/state').then((p) => {
    const line = document.getElementById('plusLine');
    const btn = document.getElementById('plusBtn');
    if (!line || !btn) return;
    if (p.premium) {
      const card = document.getElementById('plusCard');
      if (card) card.remove();
      return;
    } else if (p.pending) {
      line.textContent = 'طلبك مستني التفعيل — أول ما نأكّده هيشتغل على طول.';
      btn.textContent = 'حالة الطلب';
    } else {
      line.textContent = `فاضل ${num(p.runsLeft)} مسابقة النهاردة في الخطة المجانية. بلس = بلا حد + المستوى الصعب + «حساب سريع».`;
    }
  }).catch(() => {});

  document.getElementById('childForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    btn.disabled = true;
    try {
      await api('children', { method: 'POST', body: { name: document.getElementById('cname').value, age: document.getElementById('cage').value, avatar: document.getElementById('cav').value } });
      toast('تمت الإضافة');
      await viewDashboard();
    } catch (err) {
      document.getElementById('err').textContent = err.message;
      btn.disabled = false;
    }
  });

  document.getElementById('signout').addEventListener('click', async () => {
    await api('signout', { method: 'POST' });
    state.user = null;
    location.hash = '#/';
  });
}

// -------------------------------------------------------------- play: setup
async function viewPlay(childId) {
  view.innerHTML = `<div class="loading">بنجهّز الاختيارات…</div>`;
  if (!state.topics.length) state.topics = (await api('topics')).topics;
  if (!state.children.length) state.children = (await api('children')).children;
  const child = state.children.find((c) => String(c.id) === String(childId));
  if (!child) { location.hash = '#/dashboard'; return; }
  state.child = child;

  view.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <a class="btn ghost small" href="#/dashboard">رجوع</a>
      <span class="pill">${esc(child.avatar || '')} ${esc(child.name)}</span>
    </div>
    <h1>اختار الموضوع</h1>
    <p class="lede">كل جولة ٨ أسئلة، والمؤقت بيشتغل مع كل سؤال.</p>
    <div class="topics">
      ${state.topics.map((t) => `
        <button class="topic" data-topic="${esc(t.id)}">
          <span class="te">${esc(t.emoji)}</span>
          <b>${esc(t.name)}</b>
          <span class="muted">${t.plus ? '🔒 بلس' : num(t.perRun) + ' أسئلة'}</span>
        </button>`).join('')}
    </div>
    <div id="levels"></div>`;

  view.querySelectorAll('.topic').forEach((b) => b.addEventListener('click', () => {
    view.querySelectorAll('.topic').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    const t = topicMeta(b.dataset.topic);
    document.getElementById('levels').innerHTML = `
      <div class="card">
        <h2>${esc(t.name)} — اختار المستوى</h2>
        ${t.levels.map((l) => `
          <button class="levelBtn" data-topic="${esc(t.id)}" data-level="${l.n}">
            <b>${esc(l.name)}</b><span class="muted">${num(l.timer)} ثانية للسؤال</span>
          </button>`).join('')}
      </div>`;
    document.querySelectorAll('.levelBtn').forEach((lb) => lb.addEventListener('click', () => startRun(child, lb.dataset.topic, Number(lb.dataset.level))));
  }));
}

// -------------------------------------------------------------- play: a run
async function startRun(child, topic, level) {
  try {
    const data = await api('quiz/start', { method: 'POST', body: { childId: child.id, topic, level } });
    state.run = {
      id: data.run.id, topic, level, total: data.run.total, timer: data.run.timer,
      question: data.question, index: 0, points: 0, streak: 0, locked: false,
    };
    renderQuestion(child);
  } catch (err) {
    if (err.status === 402) {
      const d = err.data || {};
      const p = await plusInfo();
      if (d.limit) {
        upsellSheet({
          title: 'خلصت مسابقاتك المجانية النهاردة',
          body: `استعملت ${num(d.used)} من ${num(d.limit)} مسابقات في الخطة المجانية. بلس بيفتحلك ${plusOfferLine(p)}.`,
          note: `الاشتراك ${num(p.price)} جنيه — دفعة واحدة على إنستاباي، والتفعيل بإيد.`,
        });
      } else {
        upsellSheet({
          title: 'ده الجزء اللي في بلس',
          body: `${d.error || 'ده في بلس'} — وباقي اللي بيفتحه: ${plusOfferLine(p)}.`,
          note: `الاشتراك ${num(p.price)} جنيه — دفعة واحدة على إنستاباي، والتفعيل بإيد.`,
        });
      }
      return;
    }
    toast(err.message);
  }
}

function stopTimer() {
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
}

function renderQuestion(child) {
  stopTimer();
  const r = state.run;
  const q = r.question;
  const pct = Math.round((r.index / r.total) * 100);

  view.innerHTML = `
    <div class="quiz">
      <div class="qhead">
        <span class="pill">${esc(topicMeta(r.topic).name)} · ${esc(levelName(r.level))}</span>
        <span class="pill">سؤال ${num(r.index + 1)} من ${num(r.total)}</span>
        <button class="sfxBtn" type="button" data-sfx aria-pressed="false" aria-label="الصوت">🔊</button>
      </div>
      <div class="progress"><i id="pbar" style="width:${pct}%"></i></div>
      <div class="qmeta">
        <span class="coin">⭐ ${num(r.points)} نقطة</span>
        <span class="streak">🔥 سلسلة ${num(r.streak)}</span>
      </div>
      <div class="stage"><div class="ring" id="ring"><span id="ringNum">${num(r.timer)}</span></div></div>
      <div class="prompt"><div class="ask">${esc(q.prompt)}</div></div>
      <div class="choices" id="choices">
        ${q.choices.map((c, i) => `<button class="choice" data-c="${esc(c)}"><span class="cn">${num(i + 1)}</span>${esc(c)}</button>`).join('')}
      </div>
      <p class="feedback" id="fb"></p>
      <p class="muted" id="explain"></p>
    </div>`;

  const ring = document.getElementById('ring');
  const ringNum = document.getElementById('ringNum');
  const started = Date.now();
  const total = r.timer * 1000;
  r.locked = false;
  state.timer = setInterval(() => {
    const left = total - (Date.now() - started);
    const p = Math.max(0, left / total);
    if (ring) ring.style.setProperty('--p', String(Math.round(p * 100)));
    if (ring) ring.classList.toggle('low', p < 0.3);
    if (ringNum) ringNum.textContent = num(Math.max(0, Math.ceil(left / 1000)));
    if (left <= 0) {
      stopTimer();
      if (!r.locked) answer('', true);
    }
  }, 120);

  document.getElementById('choices').addEventListener('click', (e) => {
    const btn = e.target.closest('.choice');
    if (!btn || r.locked) return;
    answer(btn.dataset.c, false, btn);
  });
  wireSfxButtons();
}

async function answer(choice, timedOut, btn) {
  const r = state.run;
  if (!r || r.locked) return;
  r.locked = true;
  stopTimer();
  const q = r.question;
  const buttons = Array.from(document.querySelectorAll('.choice'));
  buttons.forEach((b) => { b.disabled = true; });

  try {
    const data = await api('quiz/answer', { method: 'POST', body: { itemId: q.id, choice } });
    buttons.forEach((b) => {
      if (b.dataset.c === data.answer) b.classList.add('ok');
      else if (b === btn) b.classList.add('bad');
    });
    r.points += data.points;
    r.streak = data.correct ? data.streak : 0;

    const fb = document.getElementById('fb');
    fb.className = 'feedback ' + (data.correct ? 'ok' : 'bad');
    fb.textContent = data.correct
      ? `صح! +${num(data.points)} نقطة${data.streakBonus ? ` (سلسلة +${num(data.streakBonus)})` : ''}${data.timeBonus ? ` (سرعة +${num(data.timeBonus)})` : ''}`
      : (timedOut ? 'خلص الوقت.' : 'مش صح.');
    const ex = document.getElementById('explain');
    if (ex) ex.textContent = `الإجابة الصح: ${data.answer} — ${data.explain}`;
    playSfx(data.correct ? 'correct' : 'wrong');

    setTimeout(() => {
      if (data.next) {
        r.index += 1;
        r.question = data.next;
        renderQuestion(state.child);
      } else {
        finishRun();
      }
    }, data.correct ? 1400 : 2600);
  } catch (err) {
    r.locked = false;
    toast(err.message);
    renderQuestion(state.child);
  }
}

async function finishRun() {
  const r = state.run;
  stopTimer();
  view.innerHTML = `<div class="loading">بنجمع النتيجة…</div>`;
  let result;
  try {
    result = (await api('quiz/finish', { method: 'POST', body: { runId: r.id } })).result;
  } catch (err) {
    toast(err.message);
    location.hash = '#/dashboard';
    return;
  }
  state.run = null;
  const t = topicMeta(result.topic);
  const word = result.score >= 80 ? 'ممتاز!' : result.score >= 50 ? 'كويس، وكمّل' : 'بداية، وكل مرة أحسن';
  view.innerHTML = `
    <div class="quiz">
      <div class="card resultCard">
        <div class="bigEmo">${result.score >= 80 ? '🎉' : result.score >= 50 ? '👏' : '💪'}</div>
        <h1>${word}</h1>
        <p class="muted">${esc(result.child.name)} · ${esc(t.name)} · ${esc(levelName(result.level))}</p>
        ${result.isBest ? '<p class="pill best">أفضل نتيجة ليك في الموضوع ده</p>' : ''}
        <div class="stat" style="margin:14px 0">
          <div><b>${num(result.correct)}</b><span>صح من ${num(result.total)}</span></div>
          <div><b>${num(result.score)}%</b><span>النتيجة</span></div>
          <div><b>${num(result.points)}</b><span>نقطة</span></div>
          <div><b>${num(result.bestStreak)}</b><span>أطول سلسلة</span></div>
        </div>
      </div>

      <div class="card">
        <h2>راجع الإجابات</h2>
        <div class="review">
          ${result.review.map((i) => `
            <div class="revItem ${i.correct ? 'ok' : 'bad'}">
              <div class="revQ"><span class="mark">${i.correct ? '✓' : '✕'}</span> ${esc(i.prompt)}</div>
              <div class="revA">الإجابة الصح: <b>${esc(i.answer)}</b>${i.chosen && !i.correct ? ` — إجابتك: ${esc(i.chosen)}` : ''}${i.chosen === null && !i.correct ? ' — مفيش إجابة (خلص الوقت)' : ''}</div>
              <div class="revE">${esc(i.explain)}</div>
            </div>`).join('')}
        </div>
      </div>

      <div class="row">
        <a class="btn" href="#/play/${result.child.id}">جولة تانية</a>
        <a class="btn ghost" href="#/child/${result.child.id}">شوف التقدّم</a>
        <button class="btn ghost sfxWide" type="button" data-sfx aria-pressed="false" aria-label="الصوت">🔊</button>
      </div>
      <p style="margin-top:10px"><a class="btn ghost" href="#/dashboard">لوحة العيلة</a></p>
    </div>`;

  playSfx(result.score >= 80 ? 'good' : 'mid');
  wireSfxButtons();

  // سطر واحد ناعم تحت النتيجة — مرة واحدة في الجلسة، ومش للمشتركين.
  const p = await plusInfo();
  if (!p.premium && !plusDismissedToday() && !plusMoment.shownThisSession) {
    plusMoment.shownThisSession = true;
    const firstTime = readFlag('msq_plus_first') !== '1';
    if (firstTime) writeFlag('msq_plus_first', '1');
    const line = document.createElement('p');
    line.className = 'plusLine';
    line.innerHTML = `${firstTime ? 'عايز المزيد؟' : 'عايز تكمل؟'} بلس بيفتح ${plusOfferLine(p)}.
      <a href="#/plus">اعرف عن Plus</a>
      <button type="button" class="linklike" id="plusNo">مش دلوقتي</button>`;
    const quiz = view.querySelector('.quiz');
    if (quiz) quiz.appendChild(line);
    const no = line.querySelector('#plusNo');
    if (no) no.addEventListener('click', () => { dismissPlusToday(); line.remove(); });
  }
}

// --------------------------------------------------------------- progress
async function viewChild(childId) {
  view.innerHTML = `<div class="loading">بنجيب تقدّم الطفل…</div>`;
  const d = await api(`children/${childId}/progress`);
  const best = d.byTopic.slice().sort((a, b) => b.best - a.best);
  const rows = d.recent.length
    ? d.recent.map((r) => `
        <div class="sess">
          <span>${new Date(r.startedAt).toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' })}</span>
          <span class="muted">${esc(topicMeta(r.topic).name)} · ${esc(levelName(r.level))}</span>
          <span class="badge ${r.score >= 60 ? 'ok' : 'bad'}">${num(r.score)}%</span>
        </div>`).join('')
    : `<div class="empty"><span class="big">📈</span>لسه مفيش جولات. أول مسابقة هتبان هنا.</div>`;

  view.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <a class="btn ghost small" href="#/dashboard">رجوع</a>
      <a class="btn gold small" href="#/play/${d.child.id}">العب دلوقتي</a>
    </div>
    <h1>${esc(d.child.avatar || '')} ${esc(d.child.name)}</h1>
    <p class="lede">${d.child.age ? num(d.child.age) + ' سنة · ' : ''}${num(d.totals.runs)} جولة · ${num(d.totals.points)} نقطة</p>

    <div class="card">
      <div class="stat">
        <div><b>${num(d.totals.runs)}</b><span>جولة</span></div>
        <div><b>${d.totals.total ? num(Math.round((d.totals.correct / d.totals.total) * 100)) : 0}%</b><span>نسبة الصح</span></div>
        <div><b>${num(d.totals.points)}</b><span>نقطة</span></div>
        <div><b>${num(d.streak)}</b><span>يوم متتابع</span></div>
      </div>
    </div>

    <div class="card">
      <h2>أفضل نتيجة في كل موضوع</h2>
      ${best.length ? best.map((t) => `
        <div class="topicBest">
          <span class="te">${esc(topicMeta(t.topic).emoji)}</span>
          <span class="who"><b>${esc(topicMeta(t.topic).name)}</b>
            <span class="muted">${num(t.runs)} جولة · متوسط ${num(t.avg)}%</span></span>
          <span class="scorePill">${num(t.best)}%</span>
        </div>`).join('') : '<p class="muted">لسه مفيش نتايج. ابدأ بجولة في أي موضوع.</p>'}
    </div>

    <div class="card">
      <h2>آخر الجولات</h2>
      ${rows}
    </div>`;
}


// --------------------------------------------------------------- مسابقة بلس
async function viewPlus() {
  view.innerHTML = `<div class="loading">بنجيب تفاصيل بلس…</div>`;
  let p;
  try { p = await api('plus/state'); } catch (err) {
    if (err.status === 401) { state.user = null; location.hash = '#/'; return; }
    throw err;
  }
  const price = num(p.price);
  const status = p.premium
    ? `<div class="card" style="border-color:#22c55e">
         <h2>بلس شغال ✓</h2>
         <p class="muted">${p.premiumUntil
           ? `اشتراكك شغال لحد ${new Date(p.premiumUntil).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' })}`
           : 'اشتراكك مدى الحياة — بلا حد.'}</p>
       </div>`
    : p.pending
      ? `<div class="card" style="border-color:#fbbf24">
           <h2>طلبك وصل ✓</h2>
           <p class="muted">مستني تفعيل من الإدارة. أول ما يتفعّل، بلس هيشتغل على طول على حسابك.</p>
           <p class="muted">رقم الطلب: <bdi>${num(p.pending.id)}</bdi> · ${new Date(p.pending.createdAt).toLocaleString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</p>
         </div>`
      : '';

  view.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <a class="btn ghost small" href="#/dashboard">رجوع</a>
      <span class="pill">${num(p.runsLeft === null ? 0 : p.runsLeft)} مسابقة فاضلة النهاردة</span>
    </div>
    <h1>مسابقة بلس</h1>
    <p class="lede">دفعة واحدة على إنستاباي، والتفعيل بإيد — من غير كروت ولا اشتراك تلقائي.</p>
    ${status}
    <div class="card">
      <h2>اللي بياخده المشترك</h2>
      <table class="plusTable">
        <thead><tr><th></th><th>مجانًا</th><th>بلس</th></tr></thead>
        <tbody>
          ${p.features.map((f) => `<tr><td>${esc(f.title)}</td><td class="muted">${esc(f.free)}</td><td><b>${esc(f.plus)}</b></td></tr>`).join('')}
        </tbody>
      </table>
    </div>
    ${p.premium ? '' : `
    <div class="card">
      <h2>السعر</h2>
      <p style="font-size:28px;margin:0 0 4px"><b>${price} جنيه</b></p>
      <p class="muted">دفعة واحدة. مدة الاشتراك بتتحدد وقت التفعيل (شهر / سنة / مدى الحياة).</p>
      <a class="btn gold" href="${esc(p.payUrl)}" target="_blank" rel="noopener">افتح لينك الدفع على إنستاباي</a>
      <p class="muted" style="margin-top:10px">أو حوّل على: <bdi><b>${esc(p.payHandle)}</b></bdi></p>
    </div>
    ${p.pending ? '' : `
    <div class="card">
      <h2>بعد ما تحوّل</h2>
      <form id="plusForm">
        <div class="field"><label for="psname">الاسم اللي حوّلت بيه</label><input id="psname" autocomplete="name" required></div>
        <div class="field"><label for="psphone">رقم الموبايل اللي حوّلت منه</label><input id="psphone" type="tel" inputmode="tel" dir="ltr" required></div>
        <div class="field"><label for="ref">رقم عملية التحويل (اختياري لو رفعت صورة)</label>
          <input id="ref" placeholder="مثال: 123456789" inputmode="numeric"></div>
        <div class="field"><label for="receipt">أو صورة الإيصال</label>
          <input id="receipt" type="file" accept="image/*"></div>
        <p class="err" id="err"></p>
        <button class="btn" type="submit">دفعت — ابعت الطلب</button>
      </form>
      <p class="muted" style="margin-top:8px">مفيش تأكيد تلقائي: الطلب بيتسجل وبنتأكد منه بإيد.</p>
    </div>`}`}`;

  const form = document.getElementById('plusForm');
  if (form) form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    const errEl = document.getElementById('err');
    errEl.textContent = '';
    const reference = document.getElementById('ref').value.trim();
    const file = document.getElementById('receipt').files[0];
    btn.disabled = true;
    btn.textContent = 'بنبعت…';
    try {
      let receipt = '';
      if (file) {
        if (file.size > 600000) throw new Error('الصورة كبيرة — صوّرها تاني بجودة أقل');
        receipt = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result));
          fr.onerror = () => reject(new Error('مش قادر أقرا الصورة'));
          fr.readAsDataURL(file);
        });
      }
      await api('plus/request', { method: 'POST', body: { reference, receipt,
        senderName: (document.getElementById('psname') || {}).value || '',
        senderPhone: (document.getElementById('psphone') || {}).value || '' } });
      toast('وصلنا طلبك ✓');
      await viewPlus();
    } catch (err) {
      errEl.textContent = err.message;
      btn.disabled = false;
      btn.textContent = 'دفعت — ابعت الطلب';
    }
  });
}

async function viewFamily() {
  view.innerHTML = `<div class="loading">بنجهّز الترتيب…</div>`;
  const data = await api('family');
  const podium = data.standings.slice(0, 3);
  view.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <a class="btn ghost small" href="#/dashboard">رجوع</a>
      <span class="pill">ترتيب العيلة</span>
    </div>
    <h1>مين الأوّل؟</h1>
    <p class="lede">الترتيب بالنقاط اللي كل طفل جمعها من المسابقات.</p>
    ${podium.length ? `<div class="podium">${podium.map((p, i) => `
      <div class="pod p${i + 1}">
        <div class="pav">${esc(p.avatar || '⭐')}</div>
        <b>${esc(p.name)}</b>
        <span>${num(p.points)} نقطة</span>
        <span class="muted">أفضل ${num(p.best)}%</span>
      </div>`).join('')}</div>` : ''}
    <div class="card">
      <h2>كل الأطفال</h2>
      ${data.standings.length ? data.standings.map((s, i) => `
        <div class="kid">
          <div class="av">${num(i + 1)}</div>
          <div class="who">
            <b>${esc(s.avatar || '')} ${esc(s.name)}</b>
            <span class="muted">${num(s.points)} نقطة · ${num(s.runs)} جولة · أفضل ${num(s.best)}%</span>
            <div style="margin-top:4px">${s.topics.map((t) => `<span class="pill tiny">${esc(topicMeta(t.topic).name)} ${num(t.best)}%</span>`).join(' ')}</div>
          </div>
          <a class="btn ghost small" href="#/child/${s.id}">التقدّم</a>
        </div>`).join('') : '<div class="empty"><span class="big">🏁</span>لسه مفيش أطفال.</div>'}
    </div>`;
}

// ---------------------------------------------------------------- router
async function route() {
  const hash = location.hash || '#/';
  stopTimer();
  try {
    if (!state.user) {
      const me = await fetch('/api/me', { credentials: 'same-origin' });
      if (me.ok) state.user = (await me.json()).user;
    }

    syncTabs(hash);
    if (hash === '#/' || hash === '') return viewLanding();
    if (hash === '#/signup') return viewSignup();

    if (!state.user) { location.hash = '#/'; return; }

    if (hash === '#/dashboard') return viewDashboard();
    if (hash === '#/family') return viewFamily();
    if (hash === '#/plus') return viewPlus();

    const play = hash.match(/^#\/play\/(\d+)$/);
    if (play) return viewPlay(play[1]);

    const child = hash.match(/^#\/child\/(\d+)$/);
    if (child) return viewChild(child[1]);

    return viewLanding();
  } catch (err) {
    if (err.status === 401) { state.user = null; location.hash = '#/'; return; }
    view.innerHTML = `<div class="card"><h2>حصل خطأ</h2><p class="muted">${esc(err.message)}</p>
      <a class="btn ghost" href="#/dashboard">جرّب تاني</a></div>`;
  }
}

function syncTabs(hash) {
  const bar = document.getElementById('tabbar');
  if (!bar) return;
  bar.hidden = !state.user;
  bar.querySelectorAll('a[data-tab]').forEach((a) => {
    const on = (a.dataset.tab === 'home' && hash === '#/dashboard') || (a.dataset.tab === 'family' && hash === '#/family');
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const out = document.getElementById('tabOut');
  if (out && !out.dataset.wired) {
    out.dataset.wired = '1';
    out.addEventListener('click', async () => {
      await api('signout', { method: 'POST' }).catch(() => {});
      state.user = null;
      location.hash = '#/';
      syncTabs('#/');
    });
  }
}

window.addEventListener('hashchange', route);
route();

// PWA: installable app shell for مسابقة.
let INSTALL_PROMPT = null;
if ('serviceWorker' in navigator) {
  // لو النسخة الجديدة من الـservice worker خدت مكان القديمة، نعمل تحديث مرة واحدة
  // عشان الصفحة تفتح على الكود الجديد من غير ما المستخدم يعمل حاجة.
  let swReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (swReloaded) return;
    swReloaded = true;
    location.reload();
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((reg) => reg.update()).catch(() => {});
  });
}
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  INSTALL_PROMPT = e;
  const host = document.querySelector('.top') || document.body;
  if (!document.querySelector('#pwaInstall')) {
    const b = document.createElement('button');
    b.id = 'pwaInstall';
    b.type = 'button';
    b.textContent = 'تثبيت';
    b.style.cssText = 'margin-inline-start:8px;min-height:36px;padding:6px 12px;border-radius:10px;border:1px solid #6d1f2c;background:transparent;color:#6d1f2c;font:inherit;font-size:14px;cursor:pointer';
    b.addEventListener('click', async () => {
      if (!INSTALL_PROMPT) return;
      INSTALL_PROMPT.prompt();
      await INSTALL_PROMPT.userChoice.catch(() => null);
      INSTALL_PROMPT = null;
      b.remove();
    });
    host.appendChild(b);
  }
});
window.addEventListener('appinstalled', () => {
  INSTALL_PROMPT = null;
  const b = document.querySelector('#pwaInstall');
  if (b) b.remove();
});
window.addEventListener('offline', () => {
  if (document.querySelector('#offlineBar')) return;
  const bar = document.createElement('div');
  bar.id = 'offlineBar';
  bar.textContent = 'إنت مش متصل — الصفحات اللي فتحتها قبل كده شغالة، والإجابة محتاجة نت.';
  bar.style.cssText = 'position:sticky;top:0;z-index:50;background:#fbf3e0;color:#6d5423;border-bottom:1px solid #e2cfa7;padding:8px 14px;font-size:14px;text-align:center';
  document.body.prepend(bar);
});
window.addEventListener('online', () => {
  const bar = document.querySelector('#offlineBar');
  if (bar) bar.remove();
});
