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
    <div class="row">
      <a class="btn ghost" href="#/family">ترتيب العيلة</a>
      <button class="btn ghost" id="signout">خروج</button>
    </div>`;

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
          <span class="muted">${num(t.perRun)} أسئلة</span>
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
  } catch (err) { toast(err.message); }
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
      </div>
      <p style="margin-top:10px"><a class="btn ghost" href="#/dashboard">لوحة العيلة</a></p>
    </div>`;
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
  window.addEventListener('load', () => { navigator.serviceWorker.register('/sw.js').catch(() => {}); });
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
