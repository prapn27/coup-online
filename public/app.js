const socket = io();

const ROLES = {
  duke: { id: 'duke', th: 'ดยุค', en: 'Duke', img: '/assets/duke.jpg', border: 'border-purple-500/70', text: 'text-purple-300', actionDesc: 'เก็บภาษี (+3 เหรียญ)', blockDesc: 'บล็อก ขอความช่วยเหลือ' },
  assassin: { id: 'assassin', th: 'นักฆ่า', en: 'Assassin', img: '/assets/assassin.jpg', border: 'border-red-500/70', text: 'text-red-300', actionDesc: 'ลอบสังหาร (-3 เหรียญ)', blockDesc: 'ไม่มีความสามารถบล็อก' },
  captain: { id: 'captain', th: 'กัปตัน', en: 'Captain', img: '/assets/captain.jpg', border: 'border-blue-500/70', text: 'text-blue-300', actionDesc: 'ปล้นเหรียญ (+2 จากเป้าหมาย)', blockDesc: 'บล็อก ปล้นเหรียญ' },
  ambassador: { id: 'ambassador', th: 'ทูต', en: 'Ambassador', img: '/assets/ambassador.jpg', border: 'border-emerald-500/70', text: 'text-emerald-300', actionDesc: 'เปลี่ยนการ์ด (จั่ว 2 ใบ)', blockDesc: 'บล็อก ปล้นเหรียญ' },
  contessa: { id: 'contessa', th: 'เคาน์เตส', en: 'Contessa', img: '/assets/contessa.jpg', border: 'border-rose-500/70', text: 'text-rose-300', actionDesc: 'ไม่มีแอ็กชันเฉพาะตัว', blockDesc: 'บล็อก ลอบสังหาร' }
};

const ACTIONS = {
  income:      { id: 'income',      th: 'รับรายได้',       cost: 0, target: false, blockRoles: [] },
  foreign_aid: { id: 'foreign_aid', th: 'ขอความช่วยเหลือ', cost: 0, target: false, blockRoles: ['duke'] },
  coup:        { id: 'coup',        th: 'รัฐประหาร',       cost: 7, target: true,  blockRoles: [] },
  tax:         { id: 'tax',         th: 'เก็บภาษี',        cost: 0, target: false, blockRoles: [] },
  assassinate: { id: 'assassinate', th: 'ลอบสังหาร',       cost: 3, target: true,  blockRoles: ['contessa'] },
  steal:       { id: 'steal',       th: 'ปล้นเหรียญ',      cost: 0, target: true,  blockRoles: ['captain', 'ambassador'] },
  exchange:    { id: 'exchange',    th: 'เปลี่ยนการ์ด',     cost: 0, target: false, blockRoles: [] }
};

let myPlayerId = null;
let roomState = null;
let exchangeSelected = [];
let timerInterval = null;
let lastPhase = null;
let lastCueKey = null;
let popupTimer = null;

// Web Audio SFX (auto-unlocks on first user gesture + clear volume)
const SFX = (() => {
  let ctx = null;
  let muted = false;
  let unlocked = false;

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function unlock() {
    const c = ensure();
    if (!c || unlocked) return;
    try {
      // Play a silent 1-sample buffer to unlock iOS Safari & Chrome autoplay policy
      const buf = c.createBuffer(1, 1, 22050);
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      src.start(0);
      unlocked = true;
    } catch (e) {}
  }

  // Unlock audio on the very first tap/click/key press
  if (typeof window !== 'undefined') {
    ['pointerdown', 'touchstart', 'click', 'keydown'].forEach(ev => {
      window.addEventListener(ev, unlock, { passive: true });
    });
  }

  function tone(freq, dur, type = 'triangle', vol = 0.22, delay = 0) {
    if (muted) return;
    const c = ensure();
    if (!c) return;
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(vol, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(c.destination);
    osc.start(now);
    osc.stop(now + dur + 0.03);
  }

  return {
    unlock,
    toggle() {
      muted = !muted;
      if (!muted) {
        unlock();
        tone(660, 0.1, 'triangle', 0.22, 0);
        tone(880, 0.14, 'triangle', 0.22, 0.08);
      }
      return muted;
    },
    play(name) {
      if (muted) return;
      if (name === 'coin') { tone(988, 0.13, 'triangle', 0.24); tone(1318, 0.22, 'triangle', 0.24, 0.08); }
      else if (name === 'card') { tone(392, 0.09, 'triangle', 0.2); tone(587, 0.11, 'triangle', 0.18, 0.06); }
      else if (name === 'challenge') { tone(240, 0.15, 'sawtooth', 0.2); tone(330, 0.15, 'sawtooth', 0.2, 0.1); tone(480, 0.24, 'sawtooth', 0.22, 0.2); }
      else if (name === 'block') { tone(440, 0.13, 'square', 0.14); tone(330, 0.2, 'square', 0.14, 0.09); }
      else if (name === 'lose') { tone(280, 0.2, 'sawtooth', 0.2); tone(175, 0.34, 'sawtooth', 0.22, 0.15); }
      else if (name === 'win') { tone(523, 0.16, 'triangle', 0.25); tone(659, 0.16, 'triangle', 0.25, 0.12); tone(784, 0.22, 'triangle', 0.26, 0.24); tone(1046, 0.4, 'triangle', 0.28, 0.38); }
      else if (name === 'turn') { tone(587, 0.12, 'triangle', 0.25, 0); tone(880, 0.22, 'triangle', 0.26, 0.09); }
      else if (name === 'alert') { tone(520, 0.11, 'sawtooth', 0.18, 0); tone(698, 0.15, 'sawtooth', 0.2, 0.09); }
      else if (name === 'eye') { tone(784, 0.08, 'sawtooth', 0.2, 0); tone(1174, 0.16, 'triangle', 0.26, 0.05); }
      else if (name === 'finisher') { tone(160, 0.22, 'sawtooth', 0.26, 0); tone(120, 0.35, 'sawtooth', 0.28, 0.12); tone(440, 0.18, 'square', 0.16, 0.22); tone(660, 0.32, 'triangle', 0.26, 0.32); }
    }
  };
})();

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), 2600);
}

function showTurnPopup(title, subtitle, mode = 'turn') {
  const popup = document.getElementById('turnPopup');
  const iconWrap = document.getElementById('turnPopupIconWrap');
  const iconEl = document.getElementById('turnPopupIcon');
  const titleEl = document.getElementById('turnPopupTitle');
  const subEl = document.getElementById('turnPopupSub');
  if (!popup) return;

  const isAlert = mode === 'alert';
  popup.className = `pointer-events-none fixed top-20 left-1/2 -translate-x-1/2 z-50 px-6 py-3.5 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center gap-3 max-w-[92vw] ${
    isAlert
      ? 'bg-red-950/92 border-red-400/70 text-red-100'
      : 'bg-amber-950/92 border-amber-400/80 text-amber-100'
  }`;
  iconWrap.className = `w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
    isAlert ? 'bg-red-500/25 text-red-300' : 'bg-amber-500/25 text-amber-300'
  }`;
  iconEl.setAttribute('data-lucide', isAlert ? 'shield-alert' : 'crown');
  titleEl.textContent = title;
  subEl.textContent = subtitle;

  // Restart CSS animation
  popup.classList.remove('turn-popup-active');
  void popup.offsetWidth;
  popup.classList.add('turn-popup-active');

  clearTimeout(popupTimer);
  popupTimer = setTimeout(() => {
    popup.classList.add('hidden');
    popup.classList.remove('turn-popup-active');
  }, 2150);

  if (window.lucide) lucide.createIcons();
}

let finisherTimer = null;
let finisherBeatTimer = null;
let cutsceneActive = false;
let pendingGameOverRender = false;
const CUTIN_THEME = {
  assassin:   { color: '#ef4444', border: 'border-red-500',     title: 'ลอบสังหาร!!',  sub: 'ASSASSINATION', label: 'ลอบสังหาร • ASSASSINATION', img: '/assets/assassin.jpg',   video: '/assets/videos/assassin.mp4',   eyeY: '26%', grad: 'from-black via-red-950/80 to-transparent' },
  coup:       { color: '#facc15', border: 'border-amber-400',   title: 'รัฐประหาร!!',  sub: 'COUP D’ÉTAT',   label: 'รัฐประหาร • COUP D’ÉTAT',   img: '/assets/duke.jpg',       video: '/assets/videos/coup.mp4',       eyeY: '28%', grad: 'from-black via-amber-950/75 to-transparent' },
  duke:       { color: '#a855f7', border: 'border-purple-400',  title: 'เก็บภาษี!!',   sub: 'ROYAL DECREE',  label: 'ดยุค • ROYAL DECREE',       img: '/assets/duke.jpg',       video: '/assets/videos/duke.mp4',       eyeY: '28%', grad: 'from-black via-purple-950/80 to-transparent' },
  captain:    { color: '#38bdf8', border: 'border-sky-400',     title: 'ปล้นสะดม!!',   sub: 'PLUNDER',       label: 'กัปตัน • PLUNDER',          img: '/assets/captain.jpg',    video: '/assets/videos/captain.mp4',    eyeY: '23%', grad: 'from-black via-sky-950/80 to-transparent' },
  ambassador: { color: '#34d399', border: 'border-emerald-400', title: 'สับเปลี่ยน!!', sub: 'EXCHANGE',      label: 'ทูต • EXCHANGE',            img: '/assets/ambassador.jpg', video: '/assets/videos/ambassador.mp4', eyeY: '26%', grad: 'from-black via-emerald-950/80 to-transparent' },
  contessa:   { color: '#fb7185', border: 'border-rose-400',    title: 'ปัดป้อง!!',    sub: 'COUNTER',       label: 'เคาน์เตส • COUNTER',        img: '/assets/contessa.jpg',   video: '/assets/videos/contessa.mp4',   eyeY: '36%', grad: 'from-black via-rose-950/80 to-transparent' },
  challenge:  { color: '#f87171', border: 'border-red-400',     title: 'จับโป๊ะ!!',    sub: 'BUSTED!',       label: 'จับโกหกสำเร็จ • BUSTED!',   img: '/assets/ambassador.jpg', video: '/assets/videos/challenge.mp4',  eyeY: '26%', grad: 'from-black via-red-950/85 to-transparent' }
};

function closeFinisherOverlay() {
  clearTimeout(finisherTimer);
  clearTimeout(finisherBeatTimer);
  cutsceneActive = false;

  const overlay = document.getElementById('finisherOverlay');
  const videoWrap = document.getElementById('finisherVideoWrap');
  const videoEl = document.getElementById('finisherVideo');
  const fallbackWrap = document.getElementById('finisherFallbackWrap');
  const fxLayer = document.getElementById('finisherFxLayer');
  const slashSlot = document.getElementById('finisherSlashSlot');

  if (videoEl) {
    videoEl.oncanplay = null;
    videoEl.onerror = null;
    videoEl.onended = null;
    videoEl.pause();
    videoEl.removeAttribute('src');
  }
  if (videoWrap) videoWrap.classList.add('hidden');
  if (fallbackWrap) fallbackWrap.classList.add('hidden');
  if (overlay) {
    overlay.classList.add('hidden');
    overlay.classList.remove('finisher-anime-live', 'finisher-anime-live-final');
  }
  if (fxLayer) fxLayer.innerHTML = '';
  if (slashSlot) slashSlot.innerHTML = '';
  document.body.classList.remove('body-shake');

  if (pendingGameOverRender && roomState && roomState.phase === 'GAME_OVER') {
    pendingGameOverRender = false;
    const goModal = document.getElementById('gameOverModal');
    if (goModal) goModal.classList.remove('hidden');
    if (roomState.winnerId === myPlayerId && window.confetti) {
      confetti({ particleCount: 110, spread: 80, origin: { y: 0.6 } });
    }
  }
}

function showFinisherOverlay(data) {
  const overlay = document.getElementById('finisherOverlay');
  const videoWrap = document.getElementById('finisherVideoWrap');
  const videoEl = document.getElementById('finisherVideo');
  const fallbackWrap = document.getElementById('finisherFallbackWrap');
  if (!overlay) return;

  const fxType = data.effectType || 'coup';
  const theme = CUTIN_THEME[fxType] || CUTIN_THEME.coup;
  const isFinal = Boolean(data.isFinalDuel);
  const isFirstLoss = Boolean(data.isFirstLoss);

  // Reset any previous cutscene cleanly
  closeFinisherOverlay();
  cutsceneActive = true;

  // Hide gameOverModal while cutscene plays so it doesn't cover the video
  const goModal = document.getElementById('gameOverModal');
  if (goModal && !goModal.classList.contains('hidden')) {
    goModal.classList.add('hidden');
    pendingGameOverRender = true;
  }

  overlay.style.setProperty('--accent', isFinal ? '#facc15' : theme.color);
  overlay.classList.remove('hidden');

  const skipBtn = document.getElementById('btnSkipCutscene');
  if (skipBtn) skipBtn.onclick = () => closeFinisherOverlay();

  // Helper: launch Mode B (2D Anime Cut-In) ONLY when video is missing or fails
  let startedMode = null;
  function startFallback2D() {
    if (startedMode) return;
    startedMode = 'fallback';
    if (videoWrap) videoWrap.classList.add('hidden');
    if (fallbackWrap) fallbackWrap.classList.remove('hidden');

    const eyeCutin = document.getElementById('finisherEyeCutin');
    const eyeImg = document.getElementById('finisherEyeImg');
    const eyeKanji = document.getElementById('finisherEyeKanji');
    const eyeSub = document.getElementById('finisherEyeSub');
    const battleStage = document.getElementById('finisherBattleStage');
    const flash = document.getElementById('finisherFlash');
    const slashSlot = document.getElementById('finisherSlashSlot');
    const topTag = document.getElementById('finisherTopTag');
    const leftCard = document.getElementById('finisherLeftCard');
    const rightCard = document.getElementById('finisherRightCard');
    const vs = document.getElementById('finisherVs');
    const vsText = document.getElementById('finisherVsText');
    const attImg = document.getElementById('finisherAttackerImg');
    const attGrad = document.getElementById('finisherAttackerGrad');
    const vicImg = document.getElementById('finisherVictimImg');
    const vicTag = document.getElementById('finisherVictimTag');
    const fxLayer = document.getElementById('finisherFxLayer');
    const totalDur = isFinal ? 3850 : 3450;

    SFX.play('eye');
    if (eyeImg) {
      eyeImg.src = theme.img;
      eyeImg.style.objectPosition = `50% ${theme.eyeY || '26%'}`;
    }
    if (eyeKanji) eyeKanji.textContent = isFinal ? 'ปิดฉากศึก!!' : theme.title;
    if (eyeSub) eyeSub.textContent = isFinal ? 'FINAL SHOWDOWN' : theme.sub;
    if (eyeCutin) {
      eyeCutin.className = `absolute top-1/2 inset-x-0 h-36 sm:h-44 overflow-hidden border-y-4 z-40 shadow-2xl bg-black ${isFinal ? 'border-amber-400' : theme.border}`;
    }

    if (battleStage) battleStage.classList.add('hidden');
    if (slashSlot) slashSlot.innerHTML = '';
    if (fxLayer) fxLayer.innerHTML = '';
    if (flash) flash.classList.remove('finisher-flash');
    void overlay.offsetWidth;
    if (eyeCutin) eyeCutin.classList.add('anime-eye-strip-active');

    finisherBeatTimer = setTimeout(() => {
      if (eyeCutin) eyeCutin.classList.add('hidden');
      SFX.play(isFinal ? 'win' : 'finisher');
      if ((isFinal || fxType === 'coup') && window.confetti) {
        confetti({ particleCount: isFinal ? 130 : 85, spread: 88, origin: { y: 0.55 } });
      }
      topTag.textContent = isFinal ? 'ศึกตัดสิน • FINAL SHOWDOWN!' : theme.label;
      topTag.className = `mx-auto mb-1 px-6 py-1.5 rounded-full text-xs sm:text-sm font-black uppercase tracking-[0.2em] border-2 bg-black/85 shadow-2xl ${isFinal ? 'border-amber-300 text-amber-200' : theme.border + ' text-white'}`;
      leftCard.className = `relative h-32 sm:h-40 w-full overflow-hidden rounded-xl border-y-4 shadow-2xl bg-slate-900 ${isFinal ? 'border-amber-400' : theme.border}`;
      attImg.src = theme.img;
      attGrad.className = `absolute inset-0 bg-gradient-to-r ${theme.grad}`;
      vicImg.src = (ROLES[data.cardRole] && ROLES[data.cardRole].img) ? ROLES[data.cardRole].img : '/assets/duke.jpg';

      document.getElementById('finisherAttackerLabel').textContent = isFinal ? '👑 ผู้คว้าชัยชนะสูงสุด' : (isFirstLoss ? 'โจมตีสำเร็จ!' : 'ผู้ปิดฉาก');
      document.getElementById('finisherAttackerName').textContent = data.attackerName || '-';
      document.getElementById('finisherAttackerBadge').textContent = isFinal ? 'ครองราชสำนัก!' : (isFirstLoss ? 'HIT!' : 'FINISH!');
      document.getElementById('finisherMethod').textContent = data.method || 'ปิดฉาก';
      vsText.textContent = isFinal ? 'WIN!' : (fxType === 'challenge' ? 'BUSTED!' : (isFirstLoss ? 'HIT!' : 'KO!'));
      if (vicTag) vicTag.textContent = isFirstLoss ? 'เสียการ์ด 1 ใบ' : 'ถูกกำจัดออกจากเกม';
      document.getElementById('finisherVictimName').textContent = data.victimName || '-';
      document.getElementById('finisherVictimCard').textContent = `${isFirstLoss ? 'เสียการ์ด' : 'เสียใบสุดท้าย'}: ${data.cardRoleTh || '-'}`;

      if (battleStage) battleStage.classList.remove('hidden');
      leftCard.classList.remove('anime-band-left', 'finisher-left', 'finisher-left-final');
      rightCard.classList.remove('anime-band-right', 'finisher-right', 'finisher-right-final');
      vs.classList.remove('finisher-vs', 'finisher-vs-final');
      void overlay.offsetWidth;
      leftCard.classList.add('anime-band-left');
      rightCard.classList.add('anime-band-right');
      vs.classList.add(isFinal ? 'finisher-vs-final' : 'finisher-vs');
      if (flash) flash.classList.add('finisher-flash');
      document.body.classList.add('body-shake');

      if (slashSlot) {
        const beam = document.createElement('div');
        beam.className = 'anime-slash-beam';
        slashSlot.appendChild(beam);
      }
      spawnRoleFinisherFx(fxType);
    }, 900);

    finisherTimer = setTimeout(() => closeFinisherOverlay(), totalDur);
  }

  // Try Mode A (Pure Fullscreen Anime Video) first
  if (videoWrap && videoEl && theme.video) {
    if (fallbackWrap) fallbackWrap.classList.add('hidden');
    let fallbackCheckTimer = setTimeout(() => {
      if (!startedMode) startFallback2D();
    }, 1200); // If video doesn't start buffering within 1.2s, fall back cleanly

    videoEl.oncanplay = () => {
      if (startedMode) return;
      startedMode = 'video';
      clearTimeout(fallbackCheckTimer);

      // Hide ALL 2D fallback elements so NOTHING overlaps the video!
      if (fallbackWrap) fallbackWrap.classList.add('hidden');
      videoWrap.classList.remove('hidden');

      const vTopTag = document.getElementById('finisherVideoTopTag');
      if (vTopTag) {
        vTopTag.textContent = isFinal ? 'ศึกตัดสิน • FINAL SHOWDOWN!' : theme.label;
        vTopTag.className = `pointer-events-none fixed top-4 left-4 z-20 px-4 py-1.5 rounded-full text-xs sm:text-sm font-black uppercase tracking-[0.18em] border bg-black/75 backdrop-blur-md text-white shadow-xl ${isFinal ? 'border-amber-300 text-amber-200' : theme.border}`;
      }
      document.getElementById('finisherVideoAttName').textContent = data.attackerName || '-';
      document.getElementById('finisherVideoVicName').textContent = data.victimName || '-';
      const vBadge = document.getElementById('finisherVideoVerdict');
      vBadge.textContent = isFinal ? 'WIN' : (fxType === 'challenge' ? 'BUSTED' : (isFirstLoss ? 'HIT' : 'KO'));
      vBadge.className = `px-2.5 py-0.5 rounded-full text-[11px] font-semibold tracking-widest border shrink-0 ${
        isFinal
          ? 'bg-amber-400/20 text-amber-200 border-amber-300/60'
          : (isFirstLoss
            ? 'bg-slate-800/95 text-sky-200 border-sky-400/40'
            : (fxType === 'challenge'
              ? 'bg-red-950/90 text-amber-200 border-red-400/45'
              : 'bg-rose-950/90 text-rose-200 border-rose-400/40'))
      }`;
      document.getElementById('finisherVideoCard').textContent = data.cardRoleTh || '';

      SFX.play(isFinal ? 'win' : 'finisher');
      if (isFinal && window.confetti) {
        confetti({ particleCount: 120, spread: 85, origin: { y: 0.55 } });
      }

      videoEl.currentTime = 0;
      videoEl.play().catch(() => startFallback2D());

      // Safety fallback timeout (13s) in case browser never fires onended
      clearTimeout(finisherTimer);
      finisherTimer = setTimeout(() => closeFinisherOverlay(), 13000);
    };

    videoEl.onended = () => {
      closeFinisherOverlay();
    };

    videoEl.onerror = () => {
      clearTimeout(fallbackCheckTimer);
      startFallback2D();
    };

    videoEl.src = theme.video;
    videoEl.load();
  } else {
    startFallback2D();
  }
}

function spawnRoleFinisherFx(type) {
  const layer = document.getElementById('finisherFxLayer');
  if (!layer) return;
  layer.innerHTML = '';

  if (type === 'assassin') {
    // 8 crimson glowing daggers orbiting and stabbing into the victim!
    for (let i = 0; i < 8; i++) {
      const ang = i * 45;
      const el = document.createElement('div');
      el.className = 'fx-dagger';
      el.style.setProperty('--ang', ang + 'deg');
      el.style.animationDelay = (i * 0.05) + 's';
      el.innerHTML = `<svg viewBox="0 0 24 58" class="w-full h-full">
        <path d="M12 58 L7 22 L12 16 L17 22 Z" fill="#f87171" stroke="#fef2f2" stroke-width="1"/>
        <rect x="4" y="14" width="16" height="4" rx="2" fill="#991b1b"/>
        <rect x="10" y="2" width="4" height="12" rx="1" fill="#450a0a"/>
      </svg>`;
      layer.appendChild(el);
    }
    const ring = document.createElement('div');
    ring.className = 'fx-shock-ring';
    ring.style.setProperty('--ring-color', '#ef4444');
    ring.style.animationDelay = '0.7s';
    layer.appendChild(ring);
  } else if (type === 'duke') {
    // Royal purple shockwave + golden tax coin avalanche
    for (let i = 0; i < 12; i++) {
      const c = document.createElement('div');
      c.className = 'fx-coin text-amber-300 font-black text-2xl';
      c.style.setProperty('--x', ((i - 5.5) * 18) + 'px');
      c.style.animationDelay = (i * 0.06) + 's';
      c.innerHTML = '🪙';
      layer.appendChild(c);
    }
    const ring = document.createElement('div');
    ring.className = 'fx-shock-ring';
    ring.style.setProperty('--ring-color', '#a855f7');
    layer.appendChild(ring);
  } else if (type === 'captain') {
    // Blue storm shockwave + swirling water/coin blast
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2;
      const p = document.createElement('div');
      p.className = 'fx-petal text-xl';
      p.style.setProperty('--tx', Math.cos(ang) * 115 + 'px');
      p.style.setProperty('--ty', Math.sin(ang) * 95 + 'px');
      p.style.setProperty('--rot', (i * 60) + 'deg');
      p.style.animationDelay = (i * 0.03) + 's';
      p.textContent = i % 2 === 0 ? '⚓' : '💰';
      layer.appendChild(p);
    }
    const ring = document.createElement('div');
    ring.className = 'fx-shock-ring';
    ring.style.setProperty('--ring-color', '#38bdf8');
    layer.appendChild(ring);
  } else if (type === 'ambassador') {
    // Emerald holographic diplomatic seal rings
    const seal = document.createElement('div');
    seal.className = 'fx-seal';
    seal.innerHTML = `<svg viewBox="0 0 120 120" class="w-40 h-40">
      <circle cx="60" cy="60" r="50" fill="none" stroke="#34d399" stroke-width="3" stroke-dasharray="10 6"/>
      <polygon points="60,12 102,60 60,108 18,60" fill="none" stroke="#6ee7b7" stroke-width="2.5"/>
      <circle cx="60" cy="60" r="26" fill="none" stroke="#a7f3d0" stroke-width="2"/>
    </svg>`;
    layer.appendChild(seal);
  } else if (type === 'contessa') {
    // Ruby rose petals & royal shield burst
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      const p = document.createElement('div');
      p.className = 'fx-petal text-xl';
      p.style.setProperty('--tx', Math.cos(ang) * 120 + 'px');
      p.style.setProperty('--ty', Math.sin(ang) * 100 + 'px');
      p.style.setProperty('--rot', (i * 90) + 'deg');
      p.textContent = '🌹';
      layer.appendChild(p);
    }
    const shield = document.createElement('div');
    shield.className = 'fx-coup-prop text-5xl';
    shield.textContent = '🛡️';
    layer.appendChild(shield);
  } else if (type === 'challenge') {
    // Giant red BUSTED / โป๊ะแตก! stamp slamming down
    const st = document.createElement('div');
    st.className = 'fx-stamp px-4 py-2 rounded-xl border-4 border-red-400 bg-red-950/90 text-red-200 text-2xl sm:text-3xl font-black tracking-wider shadow-2xl whitespace-nowrap';
    st.textContent = 'โป๊ะแตก!';
    layer.appendChild(st);
  } else {
    // Default COUP: Golden crown slam + golden shockwave
    const crown = document.createElement('div');
    crown.className = 'fx-coup-prop text-6xl drop-shadow-2xl';
    crown.textContent = '👑';
    layer.appendChild(crown);
    const ring = document.createElement('div');
    ring.className = 'fx-shock-ring';
    ring.style.setProperty('--ring-color', '#fbbf24');
    ring.style.animationDelay = '0.28s';
    layer.appendChild(ring);
  }
}

function updateTurnVisualCues(me) {
  const glow = document.getElementById('screenGlow');
  const dash = document.getElementById('myDashboard');
  const stageCard = document.getElementById('stageCard');
  if (!glow || !dash || !stageCard) return;

  const isLobbyOrOver = !roomState || roomState.phase === 'LOBBY' || roomState.phase === 'GAME_OVER';
  if (isLobbyOrOver || !me || !me.alive) {
    glow.className = 'pointer-events-none fixed inset-0 z-40 transition-opacity duration-300 opacity-0';
    dash.classList.remove('dashboard-my-turn');
    stageCard.classList.remove('stage-needs-decision');
    lastCueKey = null;
    return;
  }

  const p = roomState.pending;
  const isMyTurn = roomState.phase === 'TURN_SELECT' && roomState.currentPlayerId === myPlayerId;
  const mustDecideReaction = Boolean(
    p &&
    ['ACTION_CHALLENGE', 'BLOCK_WINDOW', 'BLOCK_CHALLENGE'].includes(roomState.phase) &&
    p.eligibleIds.includes(myPlayerId) &&
    !p.passedIds.includes(myPlayerId)
  );
  const mustLoseCard = roomState.phase === 'LOSE_INFLUENCE' && roomState.loseInfluence?.playerId === myPlayerId;
  const mustExchange = roomState.phase === 'EXCHANGE_CHOICE' && Boolean(roomState.exchange);

  // Dashboard & Stage animated highlights
  dash.classList.toggle('dashboard-my-turn', isMyTurn);
  stageCard.classList.toggle('stage-needs-decision', mustDecideReaction);

  // Screen edge glow
  if (mustDecideReaction || mustLoseCard) {
    glow.className = 'pointer-events-none fixed inset-0 z-40 transition-opacity duration-300 opacity-100 screen-glow-alert';
  } else if (isMyTurn || mustExchange) {
    glow.className = 'pointer-events-none fixed inset-0 z-40 transition-opacity duration-300 opacity-100 screen-glow-turn';
  } else {
    glow.className = 'pointer-events-none fixed inset-0 z-40 transition-opacity duration-300 opacity-0';
  }

  // Build unique cue key so popup triggers once per new decision/turn
  let cueKey = null;
  if (isMyTurn) {
    cueKey = `turn_${roomState.turnNumber}`;
    if (cueKey !== lastCueKey) {
      SFX.play('turn');
      if (me.coins >= 10) {
        showTurnPopup('ถึงตาคุณแล้ว! บังคับรัฐประหาร!', 'คุณมี 10 เหรียญขึ้นไป เลือกปุ่ม "รัฐประหาร"', 'alert');
      } else {
        showTurnPopup('ถึงตาของคุณแล้ว!', 'เลือกแอ็กชันจากแผงคำสั่งด้านล่าง', 'turn');
      }
    }
  } else if (mustDecideReaction) {
    const labelMap = {
      ACTION_CHALLENGE: ['ถึงคิวตัดสินใจ!', 'จะจับโกหก (Challenge) หรือปล่อยผ่าน?'],
      BLOCK_WINDOW: ['มีแอ็กชันพุ่งเข้ามา!', 'คุณสามารถบล็อกหรือยอมให้ทำได้'],
      BLOCK_CHALLENGE: ['มีคนประกาศบล็อก!', 'จะจับโกหกคนบล็อก หรือยอมรับ?']
    };
    const [t, s] = labelMap[roomState.phase] || ['ถึงคิวตัดสินใจ!', 'เลือกการตอบสนองของคุณ'];
    cueKey = `react_${roomState.turnNumber}_${roomState.phase}_${p.actorId}_${p.blockId || ''}`;
    if (cueKey !== lastCueKey) {
      SFX.play('alert');
      showTurnPopup(t, s, 'alert');
    }
  } else if (mustLoseCard) {
    cueKey = `lose_${roomState.turnNumber}`;
    if (cueKey !== lastCueKey) {
      SFX.play('alert');
      showTurnPopup('ต้องเสียอิทธิพล 1 ใบ!', 'เลือกการ์ด 1 ใบในหน้าต่างที่เปิดอยู่', 'alert');
    }
  } else if (mustExchange) {
    cueKey = `ex_${roomState.turnNumber}`;
    if (cueKey !== lastCueKey) {
      SFX.play('turn');
      showTurnPopup('เลือกการ์ดจากกองกลาง', 'เลือกการ์ดที่ต้องการเก็บไว้บนมือ', 'turn');
    }
  } else {
    cueKey = `wait_${roomState.turnNumber}_${roomState.phase}`;
  }

  lastCueKey = cueKey;
}

function getMe() {
  if (!roomState || !myPlayerId) return null;
  return roomState.players.find(p => p.id === myPlayerId) || null;
}

function hasRole(player, roleId) {
  return Boolean(player && player.cards.some(c => !c.revealed && c.role === roleId));
}

function updateTimerUI() {
  const wrap = document.getElementById('timerBarWrap');
  const bar = document.getElementById('timerBar');
  const label = document.getElementById('timerLabel');

  if (!roomState || !roomState.deadline) {
    wrap.classList.add('hidden');
    label.textContent = '';
    return;
  }
  const remain = Math.max(0, roomState.deadline - Date.now());
  const pct = Math.min(100, (remain / 20000) * 100);
  wrap.classList.remove('hidden');
  bar.style.width = `${pct}%`;
  label.textContent = `เหลือ ${Math.ceil(remain / 1000)} วินาที`;
}

// =========================================================
// RENDERING
// =========================================================
function render() {
  if (!roomState) return;
  const me = getMe();
  const isHost = roomState.hostId === myPlayerId;

  document.getElementById('roomCodeBadge').classList.remove('hidden');
  document.getElementById('roomCodeBadge').classList.add('flex');
  document.getElementById('headerRoomCode').textContent = roomState.code;
  document.getElementById('deckCountText').textContent = roomState.deckCount;
  const aliveCount = roomState.players.filter(p => p.alive).length;
  const totalCount = roomState.players.length;
  const alivePill = document.getElementById('aliveCounterPill');
  const backBtn = document.getElementById('btnBackLobby');
  alivePill.classList.toggle('hidden', roomState.phase === 'LOBBY');
  alivePill.classList.toggle('flex', roomState.phase !== 'LOBBY');
  document.getElementById('aliveCountText').textContent = `${aliveCount}/${totalCount}`;
  backBtn.classList.remove('hidden');
  backBtn.classList.add('flex');

  const isLobby = roomState.phase === 'LOBBY';
  document.getElementById('homeScreen').classList.add('hidden');
  document.getElementById('lobbyScreen').classList.toggle('hidden', !isLobby);
  document.getElementById('gameTable').classList.toggle('hidden', isLobby);

  if (isLobby) {
    document.getElementById('headerStatus').textContent = `ห้องรอ • ${roomState.players.length}/6 คน`;
    renderLobby(isHost);
    updateTurnVisualCues(me);
    if (window.lucide) lucide.createIcons();
    return;
  }

  const cur = roomState.players.find(p => p.id === roomState.currentPlayerId);
  document.getElementById('headerStatus').textContent = `เทิร์นที่ ${roomState.turnNumber} • ตาของ ${cur ? cur.name : '-'}`;

  renderOpponents();
  renderStage(me);
  renderMyDashboard(me);
  renderLogAndChat();
  renderScoreboard();
  renderModals(me, isHost);
  updateTurnVisualCues(me);

  if (roomState.phase === 'GAME_OVER' && lastPhase !== 'GAME_OVER') {
    if (roomState.winnerId === myPlayerId && window.confetti) {
      confetti({ particleCount: 95, spread: 75, origin: { y: 0.6 } });
    }
  }
  lastPhase = roomState.phase;
  if (window.lucide) lucide.createIcons();
}

function renderLobby(isHost) {
  document.getElementById('lobbyRoomCode').textContent = roomState.code;
  document.getElementById('lobbyPlayerCount').textContent = roomState.players.length;

  const list = document.getElementById('lobbyPlayersList');
  list.innerHTML = roomState.players.map(p => `
    <div class="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-slate-900/75 border border-white/10">
      <div class="flex items-center gap-2">
        <span class="w-2 h-2 rounded-full ${p.connected ? 'bg-emerald-400' : 'bg-slate-500'}"></span>
        <span class="text-sm font-bold text-white">${p.name}</span>
        ${p.id === roomState.hostId ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-400/30">โฮสต์</span>' : ''}
        ${p.id === myPlayerId ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-500/20 text-sky-300">คุณ</span>' : ''}
      </div>
      ${isHost && p.isBot ? `<button type="button" data-remove-bot="${p.id}" class="text-xs text-red-400 hover:text-red-300 font-semibold">ลบออก</button>` : ''}
    </div>
  `).join('');

  list.querySelectorAll('[data-remove-bot]').forEach(btn => {
    btn.addEventListener('click', () => {
      socket.emit('remove_bot', { botId: btn.getAttribute('data-remove-bot') });
    });
  });

  const btnAddBot = document.getElementById('btnAddBot');
  const btnStart = document.getElementById('btnHostStart');
  const waitMsg = document.getElementById('waitingHostMsg');

  btnAddBot.classList.toggle('hidden', !isHost || roomState.players.length >= 6);
  btnStart.classList.toggle('hidden', !isHost);
  btnStart.disabled = roomState.players.length < 2;
  waitMsg.classList.toggle('hidden', isHost);
}

function renderOpponents() {
  const grid = document.getElementById('opponentsGrid');
  const opponents = roomState.players.filter(p => p.id !== myPlayerId);

  grid.className = opponents.length <= 2
    ? 'grid grid-cols-2 gap-2.5 max-w-2xl mx-auto w-full'
    : opponents.length === 3
      ? 'grid grid-cols-3 gap-2.5'
      : 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5';

  grid.innerHTML = opponents.map(op => {
    const isCur = roomState.currentPlayerId === op.id && roomState.phase !== 'GAME_OVER';
    const isTarget = roomState.pending && roomState.pending.targetId === op.id;
    const ringCls = !op.alive
      ? 'bg-slate-950/75 border-red-900/50 opacity-55 grayscale-[65%]'
      : isCur
        ? 'border-amber-400 pulse-ring bg-amber-950/25 shadow-lg shadow-amber-500/15'
        : isTarget
          ? 'border-red-500 ring-2 ring-red-500/60 bg-red-950/20'
          : 'border-emerald-400/45 bg-slate-900/90 shadow-lg shadow-emerald-950/30';

    const statusBadge = !op.alive
      ? '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-red-600/25 border border-red-500/50 text-red-300 text-[9px] font-extrabold"><i data-lucide="skull" class="w-2.5 h-2.5"></i> ตกรอบ</span>'
      : isCur
        ? '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-amber-400/25 border border-amber-300/60 text-amber-200 text-[9px] font-extrabold"><span class="w-1.5 h-1.5 rounded-full bg-amber-300 animate-ping"></span> ตาเดิน</span>'
        : '<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[9px] font-extrabold"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> ยังอยู่</span>';

    const cardsHtml = op.cards.map(c => {
      if (c.revealed && c.role) {
        const r = ROLES[c.role];
        return `
          <div class="relative rounded-lg overflow-hidden border border-red-800/70 aspect-[3/4] card-dead">
            <img src="${r.img}" alt="${r.en}" class="w-full h-full object-cover" />
            <div class="absolute inset-0 bg-red-950/35 flex items-center justify-center">
              <span class="px-1.5 py-0.5 rounded bg-red-600/90 text-white text-[9px] font-black tracking-wider shadow">เสียแล้ว</span>
            </div>
            <div class="absolute inset-x-0 bottom-0 bg-black/85 px-1 py-0.5 text-center">
              <div class="text-[9px] font-bold text-slate-300 truncate line-through">${r.th}</div>
            </div>
          </div>
        `;
      }
      return `
        <div class="card-back rounded-lg aspect-[3/4] flex flex-col items-center justify-center p-1 border border-emerald-400/25">
          <i data-lucide="crown" class="w-4 h-4 text-amber-400/65"></i>
          <span class="text-[8px] tracking-widest text-amber-300/55 mt-1 font-bold">COUP</span>
        </div>
      `;
    }).join('');

    return `
      <div class="relative glass-panel rounded-xl p-2.5 border-2 transition ${ringCls}">
        <div class="flex items-center justify-between gap-1 mb-2">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <div class="text-xs font-extrabold truncate ${op.alive ? 'text-white' : 'text-slate-500 line-through'}">${op.name}</div>
            </div>
            <div class="flex items-center gap-1.5 mt-0.5">
              ${statusBadge}
              <span class="text-[9px] text-slate-400">${op.alive ? (op.connected ? (op.isBot ? 'บอท AI' : 'ออนไลน์') : 'หลุด') : ''}</span>
            </div>
          </div>
          <div class="flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-extrabold shrink-0 border ${
            op.alive
              ? 'bg-amber-500/15 border-amber-400/40 text-amber-300'
              : 'bg-slate-800/70 border-slate-700 text-slate-500'
          }">
            <i data-lucide="coins" class="w-3 h-3"></i> ${op.coins}
          </div>
        </div>
        <div class="grid grid-cols-2 gap-1.5">${cardsHtml}</div>
      </div>
    `;
  }).join('');
}

function renderStage(me) {
  document.getElementById('phaseBadge').textContent = roomState.stage?.badge || '-';
  document.getElementById('stageMessage').textContent = roomState.stage?.title || '';
  document.getElementById('stageSubMessage').textContent = roomState.stage?.subtitle || '';

  const ctrl = document.getElementById('reactionControls');
  ctrl.innerHTML = '';

  const p = roomState.pending;
  if (!me || !me.alive || !p) return;

  const isEligible = p.eligibleIds.includes(myPlayerId);
  const alreadyPassed = p.passedIds.includes(myPlayerId);

  if (alreadyPassed) {
    ctrl.innerHTML = '<span class="text-xs text-slate-400">คุณกดปล่อยผ่านแล้ว — กำลังรอผู้เล่นคนอื่น...</span>';
    return;
  }

  if (!isEligible) return;

  if (roomState.phase === 'ACTION_CHALLENGE' || roomState.phase === 'BLOCK_CHALLENGE') {
    const label = roomState.phase === 'ACTION_CHALLENGE' ? 'จับโกหก! (Challenge)' : 'จับโกหกคนบล็อก!';
    const passLabel = roomState.phase === 'ACTION_CHALLENGE' ? 'ปล่อยผ่าน' : 'ยอมรับการบล็อก';

    const btnC = document.createElement('button');
    btnC.type = 'button';
    btnC.className = 'reaction-bounce px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-bold text-xs sm:text-sm flex items-center gap-1.5 shadow-lg shadow-red-600/30 transition';
    btnC.innerHTML = `<i data-lucide="shield-alert" class="w-4 h-4"></i> ${label}`;
    btnC.addEventListener('click', () => socket.emit('challenge'));

    const btnP = document.createElement('button');
    btnP.type = 'button';
    btnP.className = 'reaction-bounce px-4 py-2.5 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-100 font-semibold text-xs sm:text-sm flex items-center gap-1.5 transition';
    btnP.innerHTML = `<i data-lucide="check" class="w-4 h-4"></i> ${passLabel}`;
    btnP.addEventListener('click', () => socket.emit('pass'));

    ctrl.append(btnC, btnP);
  } else if (roomState.phase === 'BLOCK_WINDOW') {
    const act = ACTIONS[p.actionId];
    act.blockRoles.forEach(rId => {
      const r = ROLES[rId];
      const owns = hasRole(me, rId);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reaction-bounce px-3.5 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-bold text-xs sm:text-sm flex items-center gap-1.5 shadow-lg shadow-amber-500/20 transition';
      btn.innerHTML = `<i data-lucide="shield" class="w-4 h-4"></i> บล็อกด้วย ${r.th} ${owns ? '(มีจริง)' : '(บลัฟ)'}`;
      btn.addEventListener('click', () => socket.emit('block', { roleId: rId }));
      ctrl.appendChild(btn);
    });
    const btnP = document.createElement('button');
    btnP.type = 'button';
    btnP.className = 'reaction-bounce px-4 py-2.5 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-100 font-semibold text-xs sm:text-sm flex items-center gap-1.5 transition';
    btnP.innerHTML = '<i data-lucide="check" class="w-4 h-4"></i> ยอมให้ทำ';
    btnP.addEventListener('click', () => socket.emit('pass'));
    ctrl.appendChild(btnP);
  }
}

function renderMyDashboard(me) {
  if (!me) return;
  const isMyTurn = roomState.phase === 'TURN_SELECT' && roomState.currentPlayerId === myPlayerId && me.alive;
  const mustCoup = isMyTurn && me.coins >= 10;

  const myNameEl = document.getElementById('myNameLabel');
  myNameEl.textContent = me.name;
  myNameEl.classList.toggle('line-through', !me.alive);
  myNameEl.classList.toggle('text-slate-500', !me.alive);
  document.getElementById('myCoins').textContent = me.coins;
  document.getElementById('myDeadTag').classList.toggle('hidden', me.alive);
  document.getElementById('mandatoryCoupBanner').classList.toggle('hidden', !mustCoup);
  document.getElementById('myTurnDot').className = isMyTurn
    ? 'w-2.5 h-2.5 rounded-full bg-amber-400 animate-ping shrink-0'
    : 'w-2.5 h-2.5 rounded-full bg-slate-600 shrink-0';

  document.getElementById('myCardsContainer').innerHTML = me.cards.map(c => {
    const r = ROLES[c.role || 'duke'];
    return `
      <div class="relative rounded-xl overflow-hidden border-2 ${r.border} aspect-[3/4] ${c.revealed ? 'card-dead' : 'shadow-lg'}">
        <img src="${r.img}" alt="${r.en}" class="w-full h-full object-cover" />
        ${c.revealed ? '<div class="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-red-600/90 text-white text-[10px] font-extrabold">เสียแล้ว</div>' : ''}
        <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/85 to-transparent p-2.5">
          <div class="flex items-baseline justify-between gap-1">
            <span class="text-sm font-extrabold ${r.text}">${r.th}</span>
            <span class="text-[10px] text-slate-400">${r.en}</span>
          </div>
          <p class="text-[10px] text-slate-300 mt-0.5">${r.actionDesc !== 'ไม่มีแอ็กชันเฉพาะตัว' ? r.actionDesc : r.blockDesc}</p>
        </div>
      </div>
    `;
  }).join('');

  document.getElementById('actionHintText').textContent = !me.alive
    ? 'คุณถูกกำจัดแล้ว'
    : isMyTurn
      ? (mustCoup ? 'ต้องเลือก รัฐประหาร (Coup)' : 'ตาของคุณ — เลือกแอ็กชันที่ต้องการ')
      : 'รอเทิร์นของคุณ...';

  document.querySelectorAll('[data-action]').forEach(btn => {
    const actId = btn.getAttribute('data-action');
    const act = ACTIONS[actId];
    let ok = isMyTurn;
    if (ok && mustCoup && actId !== 'coup') ok = false;
    if (ok && me.coins < act.cost) ok = false;
    if (ok && actId === 'steal') {
      const hasRichTarget = roomState.players.some(p => p.alive && p.id !== myPlayerId && p.coins > 0);
      if (!hasRichTarget) ok = false;
    }
    btn.disabled = !ok;
  });

  document.querySelectorAll('[data-bluff-badge]').forEach(el => {
    const rId = el.getAttribute('data-bluff-badge');
    const owns = me.alive && hasRole(me, rId);
    el.textContent = owns ? 'มีในมือ' : 'บลัฟ';
    el.className = owns
      ? 'px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/25 text-emerald-300 border border-emerald-400/40'
      : 'px-1.5 py-0.5 rounded text-[9px] font-bold bg-amber-500/15 text-amber-300/90 border border-amber-400/30';
  });
}

function renderLogAndChat() {
  const toneMap = {
    gold: 'text-amber-300 border-amber-500/30 bg-amber-500/5',
    danger: 'text-red-300 border-red-500/30 bg-red-500/5',
    block: 'text-sky-300 border-sky-500/30 bg-sky-500/5',
    action: 'text-slate-200 border-white/10 bg-white/5',
    normal: 'text-slate-300 border-white/5'
  };
  document.getElementById('eventLog').innerHTML = (roomState.logs || []).map(l => `
    <div class="px-2 py-1.5 rounded-lg border ${toneMap[l.tone] || toneMap.normal}">
      <span class="text-[10px] text-slate-500 mr-1">[T${l.turn}]</span>${l.text}
    </div>
  `).join('');

  const chatEl = document.getElementById('chatMessages');
  chatEl.innerHTML = (roomState.chat || []).map(m => `
    <div class="px-2 py-1 rounded-lg bg-slate-900/70 border border-white/5">
      <span class="font-bold text-amber-300">${m.sender}</span>
      <span class="text-[10px] text-slate-500 ml-1">${m.time}</span>
      <div class="text-slate-200 break-words">${m.text.replace(/</g, '&lt;')}</div>
    </div>
  `).join('');
  chatEl.scrollTop = chatEl.scrollHeight;
}

function renderScoreboard() {
  const el = document.getElementById('scoreboardList');
  const tag = document.getElementById('scoreboardAliveTag');
  if (!el || !roomState) return;
  const aliveCount = roomState.players.filter(p => p.alive).length;
  const totalCount = roomState.players.length;
  if (tag) tag.textContent = `เหลือ ${aliveCount}/${totalCount}`;

  const sorted = [...roomState.players].sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if ((b.wins || 0) !== (a.wins || 0)) return (b.wins || 0) - (a.wins || 0);
    if ((b.eliminations || 0) !== (a.eliminations || 0)) return (b.eliminations || 0) - (a.eliminations || 0);
    return b.coins - a.coins;
  });

  el.innerHTML = sorted.map((p, idx) => {
    const isMe = p.id === myPlayerId;
    const isCur = roomState.currentPlayerId === p.id && roomState.phase !== 'GAME_OVER' && p.alive;
    const rowCls = !p.alive
      ? 'bg-red-950/20 border-red-900/35 border-l-4 border-l-red-700/80 opacity-60'
      : isCur
        ? 'bg-amber-500/20 border-amber-400/60 border-l-4 border-l-amber-400 shadow'
        : isMe
          ? 'bg-emerald-500/15 border-emerald-400/50 border-l-4 border-l-emerald-400'
          : 'bg-slate-900/85 border-emerald-500/25 border-l-4 border-l-emerald-400/80';

    const statePill = !p.alive
      ? '<span class="px-1.5 py-0.2 rounded bg-red-600/30 border border-red-500/40 text-red-300 text-[9px] font-bold">✕ แพ้แล้ว</span>'
      : isCur
        ? '<span class="px-1.5 py-0.2 rounded bg-amber-400/25 border border-amber-300/50 text-amber-200 text-[9px] font-bold">⚡ ตาเดิน</span>'
        : '<span class="px-1.5 py-0.2 rounded bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 text-[9px] font-bold">● ยังอยู่</span>';

    return `
      <div class="flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border transition ${rowCls}">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="text-[11px] font-black w-4 text-center ${!p.alive ? 'text-slate-600' : idx === 0 ? 'text-amber-300' : 'text-emerald-300'}">${idx + 1}</span>
          <div class="min-w-0">
            <div class="font-bold text-[11px] truncate ${p.alive ? 'text-white' : 'text-slate-400 line-through'}">${p.name}</div>
            <div class="flex items-center gap-1 mt-0.5">
              ${statePill}
              <span class="text-[9px] text-slate-400">กำจัด ${p.eliminations || 0}</span>
            </div>
          </div>
        </div>
        <div class="shrink-0 text-right">
          <div class="text-xs font-black ${p.alive ? 'text-amber-300' : 'text-slate-500'}">${p.wins || 0} <span class="text-[9px] font-normal opacity-75">ชนะ</span></div>
        </div>
      </div>
    `;
  }).join('');
}

function renderModals(me, isHost) {
  // Lose Influence Modal
  const loseModal = document.getElementById('loseCardModal');
  if (roomState.phase === 'LOSE_INFLUENCE' && roomState.loseInfluence?.playerId === myPlayerId && me) {
    document.getElementById('loseCardReason').textContent = `${roomState.loseInfluence.reason} — เลือกการ์ด 1 ใบที่จะหงายทิ้ง`;
    const box = document.getElementById('loseCardChoices');
    box.innerHTML = '';
    me.cards.forEach((c, idx) => {
      if (c.revealed) return;
      const r = ROLES[c.role];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `relative rounded-xl overflow-hidden border-2 ${r.border} aspect-[3/4] text-left hover:scale-[1.03] transition`;
      btn.innerHTML = `
        <img src="${r.img}" alt="${r.en}" class="w-full h-full object-cover" />
        <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent p-2.5">
          <div class="text-sm font-extrabold ${r.text}">${r.th}</div>
          <div class="mt-1 text-[10px] font-bold text-red-300 bg-red-950/80 border border-red-500/40 rounded px-2 py-0.5 inline-block">ทิ้งใบนี้</div>
        </div>
      `;
      btn.addEventListener('click', () => socket.emit('choose_lose_card', { cardIndex: idx }));
      box.appendChild(btn);
    });
    loseModal.classList.remove('hidden');
  } else {
    loseModal.classList.add('hidden');
  }

  // Exchange Modal
  const exModal = document.getElementById('exchangeModal');
  if (roomState.phase === 'EXCHANGE_CHOICE' && roomState.exchange) {
    if (exModal.classList.contains('hidden')) exchangeSelected = [];
    renderExchangeGrid();
    exModal.classList.remove('hidden');
  } else {
    exModal.classList.add('hidden');
    exchangeSelected = [];
  }

  // Game Over Modal
  const goModal = document.getElementById('gameOverModal');
  if (roomState.phase === 'GAME_OVER') {
    const winner = roomState.players.find(p => p.id === roomState.winnerId);
    document.getElementById('gameOverTitle').textContent =
      winner?.id === myPlayerId ? 'ชัยชนะแห่งราชสำนัก!' : 'จบการรัฐประหาร';
    document.getElementById('gameOverSubtitle').textContent =
      `${winner ? winner.name : 'ผู้ชนะ'} เป็นผู้รอดชีวิตคนสุดท้าย`;
    document.getElementById('btnHostRestart').classList.toggle('hidden', !isHost);
    document.getElementById('btnHostToLobby').classList.toggle('hidden', !isHost);
    document.getElementById('guestWaitRestart').classList.toggle('hidden', isHost);
    if (cutsceneActive) { pendingGameOverRender = true; goModal.classList.add('hidden'); } else { goModal.classList.remove('hidden'); }
  } else {
    goModal.classList.add('hidden');
  }
}

function renderExchangeGrid() {
  const ex = roomState?.exchange;
  if (!ex) return;
  document.getElementById('exchangeSubtitle').textContent =
    `เลือกการ์ดที่จะเก็บไว้จำนวน ${ex.keepCount} ใบ (เลือกแล้ว ${exchangeSelected.length}/${ex.keepCount})`;
  const grid = document.getElementById('exchangeCardsGrid');
  grid.innerHTML = '';
  ex.pool.forEach((roleId, idx) => {
    const r = ROLES[roleId];
    const isSel = exchangeSelected.includes(idx);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `relative rounded-xl overflow-hidden border-2 aspect-[3/4] text-left transition ${
      isSel ? 'border-emerald-400 ring-2 ring-emerald-400/50 scale-[1.03]' : 'border-white/20 opacity-80'
    }`;
    btn.innerHTML = `
      <img src="${r.img}" alt="${r.en}" class="w-full h-full object-cover" />
      ${isSel ? '<div class="absolute top-2 right-2 px-2 py-0.5 rounded-full bg-emerald-500 text-slate-950 text-[10px] font-extrabold">เก็บไว้</div>' : ''}
      <div class="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black via-black/80 to-transparent p-2">
        <div class="text-xs font-extrabold ${r.text}">${r.th}</div>
      </div>
    `;
    btn.addEventListener('click', () => {
      if (isSel) exchangeSelected = exchangeSelected.filter(x => x !== idx);
      else if (exchangeSelected.length < ex.keepCount) exchangeSelected.push(idx);
      renderExchangeGrid();
    });
    grid.appendChild(btn);
  });
  document.getElementById('btnConfirmExchange').disabled = exchangeSelected.length !== ex.keepCount;
}

function openTargetModal(actionId) {
  const act = ACTIONS[actionId];
  document.getElementById('targetModalTitle').textContent = `เลือกเป้าหมายสำหรับ "${act.th}"`;
  const list = document.getElementById('targetList');
  list.innerHTML = '';

  const ops = roomState.players.filter(p => p.alive && p.id !== myPlayerId);
  ops.forEach(op => {
    const disabled = actionId === 'steal' && op.coins === 0;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.disabled = disabled;
    btn.className = `w-full p-3 rounded-xl border text-left flex items-center justify-between transition ${
      disabled ? 'bg-slate-900/40 border-white/5 opacity-40 cursor-not-allowed' : 'bg-slate-800/80 hover:bg-slate-700 border-white/15 hover:border-amber-400/60'
    }`;
    const liveCount = op.cards.filter(c => !c.revealed).length;
    btn.innerHTML = `
      <div>
        <div class="font-bold text-sm text-white">${op.name}</div>
        <div class="text-xs text-slate-400">การ์ดที่เหลือ: ${liveCount} ใบ</div>
      </div>
      <div class="px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 text-xs font-bold">${op.coins} เหรียญ</div>
    `;
    btn.addEventListener('click', () => {
      document.getElementById('targetModal').classList.add('hidden');
      socket.emit('declare_action', { actionId, targetId: op.id });
    });
    list.appendChild(btn);
  });

  document.getElementById('targetModal').classList.remove('hidden');
}

// =========================================================
// SOCKET EVENTS & DOM WIRING
// =========================================================
socket.on('connect', () => {
  if (!roomState) {
    document.getElementById('headerStatus').textContent = 'เชื่อมต่อออนไลน์พร้อมเล่น';
  }
});

socket.on('room_state', (data) => {
  roomState = data;
  render();
});

socket.on('sfx', (name) => SFX.play(name));
socket.on('finisher', (data) => showFinisherOverlay(data));

window.addEventListener('DOMContentLoaded', () => {
  // Build rules list
  document.getElementById('rulesRoleList').innerHTML = Object.values(ROLES).map(r => `
    <div class="flex items-center gap-3 p-2.5 rounded-xl bg-slate-900/75 border ${r.border}">
      <img src="${r.img}" alt="${r.en}" class="w-12 h-16 rounded-lg object-cover shrink-0" />
      <div>
        <div class="font-bold ${r.text}">${r.th} (${r.en})</div>
        <div class="text-xs text-slate-200">แอ็กชัน: ${r.actionDesc}</div>
        <div class="text-xs text-slate-400">บล็อก: ${r.blockDesc}</div>
      </div>
    </div>
  `).join('');

  // Auto-fill room code from URL ?room=XXXX
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom) {
    document.getElementById('joinCodeInput').value = urlRoom.toUpperCase().slice(0, 4);
  }

  document.getElementById('btnCreateRoom').addEventListener('click', () => {
    const name = document.getElementById('nicknameInput').value.trim() || 'ผู้บัญชาการ';
    socket.emit('create_room', { name }, (res) => {
      if (res?.ok) {
        myPlayerId = res.playerId;
        document.getElementById('homeError').classList.add('hidden');
      }
    });
  });

  document.getElementById('btnJoinRoom').addEventListener('click', () => {
    const name = document.getElementById('nicknameInput').value.trim() || 'ผู้ท้าชิง';
    const code = document.getElementById('joinCodeInput').value.trim().toUpperCase();
    const errEl = document.getElementById('homeError');
    if (code.length < 4) {
      errEl.textContent = 'กรุณากรอกรหัสห้อง 4 ตัวอักษร';
      errEl.classList.remove('hidden');
      return;
    }
    socket.emit('join_room', { code, name }, (res) => {
      if (res?.ok) {
        myPlayerId = res.playerId;
        errEl.classList.add('hidden');
      } else {
        errEl.textContent = res?.error || 'ไม่สามารถเข้าห้องได้';
        errEl.classList.remove('hidden');
      }
    });
  });

  document.getElementById('btnCopyInvite').addEventListener('click', () => {
    if (!roomState) return;
    const url = `${window.location.origin}/?room=${roomState.code}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(url).then(() => showToast(`คัดลอกลิงก์เชิญห้อง ${roomState.code} แล้ว!`)).catch(() => showToast(`รหัสห้อง: ${roomState.code}`));
    } else {
      showToast(`รหัสห้อง: ${roomState.code}`);
    }
  });

  document.getElementById('btnAddBot').addEventListener('click', () => socket.emit('add_bot'));
  document.getElementById('btnHostStart').addEventListener('click', () => socket.emit('start_game'));
  document.getElementById('btnHostRestart').addEventListener('click', () => socket.emit('start_game'));
  document.getElementById('btnHostToLobby').addEventListener('click', () => socket.emit('return_to_lobby'));
  document.getElementById('btnBackLobby').addEventListener('click', () => {
    if (!roomState) return;
    if (roomState.phase === 'LOBBY') {
      socket.emit('leave_room');
      roomState = null;
      myPlayerId = null;
      lastCueKey = null;
      document.getElementById('lobbyScreen').classList.add('hidden');
      document.getElementById('gameTable').classList.add('hidden');
      document.getElementById('homeScreen').classList.remove('hidden');
      document.getElementById('roomCodeBadge').classList.add('hidden');
      document.getElementById('aliveCounterPill').classList.add('hidden');
      document.getElementById('btnBackLobby').classList.add('hidden');
      document.getElementById('headerStatus').textContent = 'เชื่อมต่อออนไลน์พร้อมเล่น';
    } else if (roomState.hostId === myPlayerId) {
      socket.emit('return_to_lobby');
    } else {
      socket.emit('leave_room');
      roomState = null;
      myPlayerId = null;
      lastCueKey = null;
      document.getElementById('gameTable').classList.add('hidden');
      document.getElementById('lobbyScreen').classList.add('hidden');
      document.getElementById('homeScreen').classList.remove('hidden');
      document.getElementById('roomCodeBadge').classList.add('hidden');
      document.getElementById('aliveCounterPill').classList.add('hidden');
      document.getElementById('btnBackLobby').classList.add('hidden');
      document.getElementById('headerStatus').textContent = 'เชื่อมต่อออนไลน์พร้อมเล่น';
    }
  });

  document.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      const actId = btn.getAttribute('data-action');
      const act = ACTIONS[actId];
      if (!act || btn.disabled) return;
      if (act.target) openTargetModal(actId);
      else socket.emit('declare_action', { actionId: actId, targetId: null });
    });
  });

  document.getElementById('btnCancelTarget').addEventListener('click', () => {
    document.getElementById('targetModal').classList.add('hidden');
  });

  document.getElementById('btnConfirmExchange').addEventListener('click', () => {
    socket.emit('confirm_exchange', { selectedIndices: exchangeSelected });
  });

  document.getElementById('btnRules').addEventListener('click', () => document.getElementById('rulesModal').classList.remove('hidden'));
  document.getElementById('btnCloseRules').addEventListener('click', () => document.getElementById('rulesModal').classList.add('hidden'));

  document.getElementById('btnSound').addEventListener('click', () => {
    const muted = SFX.toggle();
    const icon = document.getElementById('soundIcon');
    icon.setAttribute('data-lucide', muted ? 'volume-x' : 'volume-2');
    if (window.lucide) lucide.createIcons();
  });

  // Tabs: Log vs Chat
  document.getElementById('tabLog').addEventListener('click', () => {
    document.getElementById('eventLog').classList.remove('hidden');
    document.getElementById('chatPane').classList.add('hidden');
    document.getElementById('tabLog').className = 'px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-500/20 text-amber-300';
    document.getElementById('tabChat').className = 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-400 hover:text-slate-200';
  });
  document.getElementById('tabChat').addEventListener('click', () => {
    document.getElementById('eventLog').classList.add('hidden');
    document.getElementById('chatPane').classList.remove('hidden');
    document.getElementById('tabChat').className = 'px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-500/20 text-amber-300';
    document.getElementById('tabLog').className = 'px-2.5 py-1 rounded-lg text-xs font-bold text-slate-400 hover:text-slate-200';
  });

  document.getElementById('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('chatInput');
    const text = input.value.trim();
    if (!text) return;
    socket.emit('send_chat', { text });
    input.value = '';
  });

  if (timerInterval) clearInterval(timerInterval);
  timerInterval = setInterval(updateTimerUI, 250);
  if (window.lucide) lucide.createIcons();
});
