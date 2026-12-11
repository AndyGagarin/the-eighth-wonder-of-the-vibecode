import boxImage from './assets/box.png';
import './style.css';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInAnonymously,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  type User
} from 'firebase/auth';
import {
  getDatabase,
  ref,
  onValue,
  push,
  set,
  update,
  get,
  runTransaction,
  type Database
} from 'firebase/database';

type VoteType = 'like' | 'hit';
type Vote = { type: VoteType; uid: string; updatedAt: number };
type Presentation = {
  name: string;
  topic: string;
  status: 'active' | 'finished';
  likes?: number;
  hits?: number;
};

const env = import.meta.env;
const config = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: env.VITE_FIREBASE_DATABASE_URL,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID
};
const configured = Object.values(config).every(Boolean);

let auth: ReturnType<typeof getAuth>;
let db: Database;
let currentUser: User | null = null;
let isAdmin = false;
let currentPresentationId = '';
let currentPresentation: Presentation | null = null;
let votingEnabled = true;
let stageMode = false;
let stageTimer: number | undefined;
let previousVotes: Record<string, Vote> | null = null;
let likes = 0;
let hits = 0;
let unsubRoom: (() => void) | undefined;
let unsubPresentation: (() => void) | undefined;
let unsubVotes: (() => void) | undefined;
let unsubAuth: (() => void) | undefined;
let holdTimer: number | undefined;
let holdInterval: number | undefined;
let holdActive = false;
let pointerDown = false;
let toastTimer: number | undefined;

const appRoot = document.querySelector<HTMLDivElement>('#app')!;
appRoot.innerHTML = `
  <main class="experience" id="experience">
    <div class="wordmark" aria-label="Respect With Your Friend">RESPECT<span>WITH YOUR FRIEND</span></div>
    <button class="admin-trigger" id="admin-open" aria-label="Открыть админку" title="Админка">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5 19 6v5.1c0 4.6-2.8 7.7-7 9.4-4.2-1.7-7-4.8-7-9.4V6l7-2.5Z"/><path d="m9.2 12 1.8 1.8 3.9-4"/></svg>
    </button>

    <section class="box-world" aria-label="Интерактивная коробка">
      <div class="world-glow"></div>
      <div class="particle-layer" id="particle-layer" aria-hidden="true"></div>
      <div class="box-hit-area" id="box-hit-area" role="button" tabindex="0" aria-label="Зажми коробку, чтобы отправить респект. Коротко нажми, чтобы ударить">
        <div class="box-shadow"></div>
        <img class="box-character" id="box-character" src="${boxImage}" alt="" draggable="false" />
        <div class="touch-ripple" id="touch-ripple"></div>
      </div>
      <div class="interaction-hint" id="interaction-hint">Зажми коробку</div>
      <div class="vote-stats" id="vote-stats" aria-label="Соотношение респектов и ударов">
        <span class="vote-stats-count like">
          <span class="vote-stats-icon" aria-hidden="true">✦</span>
          <span id="like-count">0</span>
        </span>
        <div class="vote-stats-track" role="presentation"><span class="vote-stats-fill" id="vote-fill"></span></div>
        <span class="vote-stats-count hit">
          <span id="hit-count">0</span>
          <span class="vote-stats-icon" aria-hidden="true">✧</span>
        </span>
      </div>
      <div class="status-line" id="status-line" aria-live="polite">Подключаемся…</div>
    </section>

    <div class="toast" id="toast" role="status" aria-live="polite"></div>
  </main>

  <div class="stage-overlay" id="stage-overlay" aria-hidden="true">
    <div class="stage-content"><span class="stage-kicker">RESPECT WITH YOUR FRIEND</span><h2 id="stage-name"></h2><p id="stage-topic"></p><span class="stage-line"></span><span class="stage-caption">ВАШ ВЫХОД</span></div>
  </div>

  <div class="modal-backdrop" id="admin-modal" aria-hidden="true">
    <section class="modal admin-modal" role="dialog" aria-modal="true" aria-labelledby="admin-title">
      <button class="modal-close" data-close="admin-modal" aria-label="Закрыть">×</button>
      <div class="modal-kicker">RESPECT WITH YOUR FRIEND</div><h2 id="admin-title">Администрирование</h2>
      <div id="admin-login">
        <p class="modal-description">Вход в панель управления мероприятием.</p>
        <label>Email<input id="admin-email" type="email" autocomplete="username" placeholder="admin@example.com"></label>
        <label>Пароль<input id="admin-password" type="password" autocomplete="current-password" placeholder="Пароль"></label>
        <button class="primary-action full" id="admin-login-button">Войти</button>
        <p class="form-error" id="admin-error"></p>
      </div>
      <div id="admin-controls" hidden>
        <div class="admin-status"><i></i> Права администратора подтверждены</div>
        <label>Имя выступающего<input id="edit-name" placeholder="Имя выступающего"></label>
        <label>Тема работы<input id="edit-topic" placeholder="Название работы"></label>
        <div class="admin-grid">
          <button class="primary-action" id="save-presenter">Начать выступление</button>
          <button class="secondary-action" id="stage-toggle">Показать заставку</button>
          <button class="secondary-action" id="voting-toggle">Остановить взаимодействие</button>
          <button class="secondary-action" id="next-presenter">Завершить выступление</button>
          <button class="danger-action" id="reset-room">Сбросить результат</button>
          <button class="secondary-action" id="admin-logout">Выйти</button>
        </div>
        <p class="modal-description small">Пользователь может выбрать только одно действие: респект или удар. Новый выбор заменяет предыдущий.</p>
      </div>
    </section>
  </div>

  <div class="config-warning" id="config-warning" hidden>Firebase не настроен. Проверь переменные VITE_FIREBASE_* в .env.</div>
`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function toast(message: string) {
  const el = $('toast');
  el.textContent = message;
  el.classList.add('show');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2200);
}

function showModal(id: string) {
  const el = $(id);
  el.classList.add('visible');
  el.setAttribute('aria-hidden', 'false');
}
function hideModal(id: string) {
  const el = $(id);
  el.classList.remove('visible');
  el.setAttribute('aria-hidden', 'true');
}

document.querySelectorAll<HTMLElement>('[data-close]').forEach(el => el.addEventListener('click', () => hideModal(el.dataset.close!)));
document.querySelectorAll<HTMLElement>('.modal-backdrop').forEach(el => el.addEventListener('click', e => {
  if (e.target === el) hideModal(el.id);
}));
$('admin-open').addEventListener('click', () => showModal('admin-modal'));

function setStatus(message: string, offline = false) {
  const el = $('status-line');
  el.textContent = message;
  el.classList.toggle('offline', offline);
}

function spawnParticles(type: VoteType, amount = 5, local = false) {
  const layer = $('particle-layer');
  const box = $('box-character');
  const count = Math.min(amount, 14);
  const isLike = type === 'like';

  for (let i = 0; i < count; i++) {
    const particle = document.createElement('span');
    particle.className = `respect-particle ${isLike ? 'particle-like particle-rise' : 'particle-hit particle-fall'}`;
    particle.textContent = isLike ? 'RESPECT' : '-REP';

    if (isLike) {
      const spread = (Math.random() - 0.5) * 140;
      particle.style.setProperty('--x', `${spread}px`);
      particle.style.setProperty('--x-mid', `${spread * 0.2}px`);
      particle.style.setProperty('--y', `${-55 - Math.random() * 75}px`); // было −120…−280
      particle.style.setProperty('--rot', `${(Math.random() - 0.5) * 30}deg`);
    } else {
      const spread = (Math.random() - 0.5) * 180;
      particle.style.setProperty('--x', `${spread}px`);
      particle.style.setProperty('--y', `${80 + Math.random() * 140}px`);
      particle.style.setProperty('--spin', `${(Math.random() - 0.5) * 180}deg`);
    }

    particle.style.setProperty('--delay', `${Math.random() * 120}ms`);
    layer.appendChild(particle);
    window.setTimeout(() => particle.remove(), 1150);
  }

  box.classList.remove('box-like', 'box-hit');
  void box.offsetWidth;
  box.classList.add(isLike ? 'box-like' : 'box-hit');

  $('touch-ripple').classList.remove('ripple-like', 'ripple-hit');
  void $('touch-ripple').offsetWidth;
  $('touch-ripple').classList.add(isLike ? 'ripple-like' : 'ripple-hit');

  if (local) $('box-hit-area').classList.add('is-interacting');
}

function renderCounts() {
  const stats = $('vote-stats');
  const likeEl = $('like-count');
  const hitEl = $('hit-count');
  const fillEl = $('vote-fill');
  if (!stats || !likeEl || !hitEl || !fillEl) return;
  stats.classList.toggle('visible', Boolean(currentPresentationId));
  likeEl.textContent = String(likes);
  hitEl.textContent = String(hits);
  const total = likes + hits;
  const pct = total === 0 ? 50 : Math.round((likes / total) * 100);
  fillEl.style.width = `${pct}%`;
}

function renderPresenter() {
  $('stage-name').textContent = currentPresentation?.name || '';
  $('stage-topic').textContent = currentPresentation?.topic || '';
  $('stage-toggle').textContent = stageMode ? 'Скрыть заставку' : 'Показать заставку';
  $('voting-toggle').textContent = votingEnabled ? 'Остановить взаимодействие' : 'Возобновить взаимодействие';
  $('box-hit-area').classList.toggle('disabled', !votingEnabled || !currentPresentationId);
  $('interaction-hint').textContent = !currentPresentationId
    ? 'Скоро начнём'
    : !votingEnabled ? 'Пока нельзя взаимодействовать' : 'Зажми коробку';
}

function showStage(show: boolean) {
  const overlay = $('stage-overlay');
  overlay.classList.toggle('visible', show);
  overlay.setAttribute('aria-hidden', String(!show));
}

async function submitVote(type: VoteType) {
  if (!currentUser || !db || !currentPresentationId || !votingEnabled) return;
  try {
    const voteRef = ref(db, `votes/${currentPresentationId}/${currentUser.uid}`);
    await runTransaction(voteRef, current => {
      if (current?.type === type) return current;
      return { type, uid: currentUser!.uid, updatedAt: Date.now() } satisfies Vote;
    });
  } catch (error) {
    console.error(error);
    toast('Не удалось сохранить выбор. Проверь подключение.');
  }
}

function stopHold() {
  pointerDown = false;
  if (holdTimer) window.clearTimeout(holdTimer);
  if (holdInterval) window.clearInterval(holdInterval);
  holdTimer = undefined;
  holdInterval = undefined;
  $('box-hit-area').classList.remove('is-pressed', 'is-interacting');
  if (holdActive) $('interaction-hint').textContent = 'Зажми коробку';
  holdActive = false;
}

function beginInteraction() {
  if (!votingEnabled || !currentPresentationId || !currentUser || pointerDown) return;
  pointerDown = true;
  holdActive = false;
  $('box-hit-area').classList.add('is-pressed');
  holdTimer = window.setTimeout(() => {
    if (!pointerDown) return;
    holdActive = true;
    $('interaction-hint').textContent = 'RESPECT';
    void submitVote('like');
    spawnParticles('like', 7, true);
    holdInterval = window.setInterval(() => {
      if (!pointerDown) return;
      spawnParticles('like', 5, true);
    }, 170);
  }, 190);
}

function endInteraction(cancelled = false) {
  if (!pointerDown) return;
  if (holdTimer) window.clearTimeout(holdTimer);
  holdTimer = undefined;
  if (!holdActive && !cancelled) {
    $('interaction-hint').textContent = 'УДАР!';
    void submitVote('hit');
    spawnParticles('hit', 12, true);
  }
  stopHold();
}

function setupBoxInteraction() {
  const target = $('box-hit-area');
  target.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    target.setPointerCapture?.(event.pointerId);
    beginInteraction();
  });
  target.addEventListener('pointerup', () => endInteraction(false));
  target.addEventListener('pointercancel', () => endInteraction(true));
  target.addEventListener('lostpointercapture', () => endInteraction(true));
  target.addEventListener('contextmenu', event => event.preventDefault());
  target.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!pointerDown) beginInteraction();
    }
  });
  target.addEventListener('keyup', event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      endInteraction(false);
    }
  });
}
setupBoxInteraction();

function attachRoomListeners() {
  unsubRoom?.();
  unsubRoom = onValue(ref(db, 'room'), snapshot => {
    const room = snapshot.val() || {};
    const nextId = room.currentPresentationId || '';
    stageMode = Boolean(room.stageMode);
    votingEnabled = room.votingEnabled !== false;
    if (nextId !== currentPresentationId) {
      currentPresentationId = nextId;
      attachPresentationListeners();
    }
    if (stageTimer) window.clearTimeout(stageTimer);
    showStage(stageMode);
    if (stageMode) {
      const remaining = Math.max(0, Number(room.stageUntil || 0) - Date.now());
      stageTimer = window.setTimeout(() => showStage(false), remaining || 5000);
    }
    renderPresenter();
  }, error => {
    console.error(error);
    setStatus('Нет доступа к комнате', true);
  });
}

function attachPresentationListeners() {
  unsubPresentation?.();
  unsubVotes?.();
  previousVotes = null;
  likes = 0;
  hits = 0;
  renderCounts();
  if (!currentPresentationId) {
    currentPresentation = null;
    renderPresenter();
    return;
  }
  unsubPresentation = onValue(ref(db, `presentations/${currentPresentationId}`), snapshot => {
    currentPresentation = snapshot.val();
    renderPresenter();
  });
  const votesRef = ref(db, `votes/${currentPresentationId}`);
  unsubVotes = onValue(votesRef, snapshot => {
    const rawVotes = (snapshot.val() || {}) as Record<string, any>;
    const nextVotes: Record<string, Vote> = {};

    for (const [uid, value] of Object.entries(rawVotes)) {
      if (value?.type === 'like' || value?.type === 'hit') {
        nextVotes[uid] = value as Vote;
        continue;
      }
      const legacyEvents = Object.values(value || {}) as Array<{ type?: string; createdAt?: number; uid?: string }>;
      const latest = legacyEvents
        .filter(event => event.type === 'like' || event.type === 'dislike' || event.type === 'hit')
        .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))[0];
      if (latest) {
        nextVotes[uid] = {
          type: latest.type === 'like' ? 'like' : 'hit',
          uid,
          updatedAt: Number(latest.createdAt || 0)
        };
      }
    }

    likes = 0;
    hits = 0;
    for (const [uid, vote] of Object.entries(nextVotes)) {
      if (vote.type === 'like') likes++;
      if (vote.type === 'hit') hits++;
      const previous = previousVotes?.[uid]?.type;
      if (previousVotes && previous !== vote.type && uid !== currentUser?.uid) {
        spawnParticles(vote.type === 'like' ? 'like' : 'hit', vote.type === 'like' ? 5 : 8);
      }
    }
    previousVotes = nextVotes;
    renderCounts();
  }, error => {
    console.error(error);
    setStatus('Не удалось загрузить выборы', true);
  });
}

function attachLeaderboard() {
  onValue(ref(db, 'presentations'), snapshot => {
    const items = Object.entries((snapshot.val() || {}) as Record<string, Presentation>)
      .filter(([, p]) => p.status === 'finished')
      .sort((a, b) => ((b[1].likes || 0) - (b[1].hits || 0)) - ((a[1].likes || 0) - (a[1].hits || 0)));
    const summary = items.map(([id, p]) => `${p.name || id}: ${p.likes || 0} / ${p.hits || 0}`).join('\n');
    $('admin-title').dataset.summary = summary;
  });
}

async function createPresentation() {
  if (!isAdmin || !currentUser) return;
  const name = ($('edit-name') as HTMLInputElement).value.trim();
  const topic = ($('edit-topic') as HTMLInputElement).value.trim();
  if (!name) { toast('Укажи имя выступающего'); return; }
  const id = push(ref(db, 'presentations')).key!;
  if (currentPresentationId) {
    await update(ref(db, `presentations/${currentPresentationId}`), {
      status: 'finished', likes, hits, finishedAt: Date.now()
    });
  }
  await set(ref(db, `presentations/${id}`), {
    name, topic, status: 'active', likes: 0, hits: 0, startedAt: Date.now()
  });
  await set(ref(db, 'room'), {
    currentPresentationId: id, stageMode: true, stageUntil: Date.now() + 5000, votingEnabled: true
  });
  hideModal('admin-modal');
  toast('Новое выступление началось');
}

async function adminAction(action: 'stage' | 'voting' | 'finish' | 'reset') {
  if (!isAdmin) return;
  if (action === 'stage') {
    const next = !stageMode;
    await update(ref(db, 'room'), { stageMode: next, stageUntil: next ? Date.now() + 5000 : null });
  }
  if (action === 'voting') await update(ref(db, 'room'), { votingEnabled: !votingEnabled });
  if (action === 'finish') {
    if (currentPresentationId) {
      await update(ref(db, `presentations/${currentPresentationId}`), {
        status: 'finished', likes, hits, finishedAt: Date.now()
      });
    }
    await update(ref(db, 'room'), { stageMode: false, stageUntil: null, votingEnabled: false });
    toast('Выступление завершено');
  }
  if (action === 'reset') {
    if (!confirm('Удалить все выборы текущего выступления?')) return;
    if (currentPresentationId) {
      await set(ref(db, `votes/${currentPresentationId}`), null);
      await update(ref(db, `presentations/${currentPresentationId}`), { likes: 0, hits: 0 });
    }
    likes = 0;
    hits = 0;
    previousVotes = {};
    renderCounts();
    toast('Результат сброшен');
  }
}

$('admin-login-button').addEventListener('click', async () => {
  const email = ($('admin-email') as HTMLInputElement).value.trim();
  const password = ($('admin-password') as HTMLInputElement).value;
  $('admin-error').textContent = '';
  try {
    await signInWithEmailAndPassword(auth, email, password);
  } catch (error) {
    console.error(error);
    $('admin-error').textContent = 'Не удалось войти. Проверь email и пароль.';
  }
});
$('save-presenter').addEventListener('click', () => void createPresentation().catch(error => { console.error(error); toast('Не удалось начать выступление'); }));
$('stage-toggle').addEventListener('click', () => void adminAction('stage').catch(console.error));
$('voting-toggle').addEventListener('click', () => void adminAction('voting').catch(console.error));
$('next-presenter').addEventListener('click', () => void adminAction('finish').catch(console.error));
$('reset-room').addEventListener('click', () => void adminAction('reset').catch(console.error));
$('admin-logout').addEventListener('click', () => void signOut(auth));

function renderAdmin(user: User | null, admin: boolean) {
  $('admin-login').toggleAttribute('hidden', Boolean(user && admin));
  $('admin-controls').toggleAttribute('hidden', !(user && admin));
  if (user && !admin) $('admin-error').textContent = 'У этой учётной записи нет прав администратора.';
}

async function init() {
  if (!configured) {
    $('config-warning').hidden = false;
    setStatus('Firebase не настроен', true);
    $('box-hit-area').classList.add('disabled');
    return;
  }
  try {
    const firebaseApp = initializeApp(config);
    auth = getAuth(firebaseApp);
    db = getDatabase(firebaseApp);
    unsubAuth = onAuthStateChanged(auth, async user => {
      if (!user) {
        try { await signInAnonymously(auth); }
        catch (error) { console.error(error); setStatus('Ошибка авторизации', true); }
        return;
      }
      currentUser = user;
      try {
        const adminSnap = await get(ref(db, `admins/${user.uid}`));
        isAdmin = adminSnap.val() === true;
      } catch (error) {
        console.error(error);
        isAdmin = false;
      }
      renderAdmin(user, isAdmin);
      attachRoomListeners();
      attachLeaderboard();
      setStatus('На связи');
    });
    onValue(ref(db, '.info/connected'), snapshot => {
      if (snapshot.val() === true) setStatus('На связи');
      else setStatus('Переподключение…');
    });
  } catch (error) {
    console.error(error);
    setStatus('Ошибка подключения', true);
    toast('Не удалось подключиться к Firebase');
  }
}

void init();

window.addEventListener('beforeunload', () => {
  stopHold();
  unsubRoom?.();
  unsubPresentation?.();
  unsubVotes?.();
  unsubAuth?.();
});