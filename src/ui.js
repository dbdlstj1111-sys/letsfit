import { $, esc } from './util.js';

// opts.swipe: 위→아래로 쓸어내려 닫기 허용(기본 true). 저장할 내용이 있는 시트(루틴 편집, 운동 완료)는 false.
// opts.onClose: 쓸어내리거나 바깥을 눌러 닫을 때 할 일(기본: 그냥 닫기)
let sheetOpts = {};
export function openSheet(html, opts = {}) {
  sheetOpts = opts;
  const p = $('#panel');
  p.innerHTML = html; p.style.transform = ''; p.scrollTop = 0;
  p.classList.toggle('swipeable', opts.swipe !== false);
  $('#sheet').classList.add('on');
}
export function closeSheet() { $('#sheet').classList.remove('on'); $('#panel').innerHTML = ''; $('#panel').style.transform = ''; sheetOpts = {}; }
export function dismissSheet() { const f = sheetOpts.onClose; if (f) f(); else closeSheet(); }

/* 시트 쓸어내려 닫기: 손잡이·제목 부분에서 시작하거나, 목록이 맨 위일 때 아래로 끌면 시트가 따라 내려온다 */
export function initSheetSwipe() {
  const p = $('#panel');
  let g = null;
  const y = e => (e.touches ? e.touches[0] : e).clientY;
  const x = e => (e.touches ? e.touches[0] : e).clientX;
  p.addEventListener('touchstart', e => {
    if (!p.classList.contains('swipeable') || e.touches.length > 1) return;
    const top = p.getBoundingClientRect().top;
    g = {y: y(e), x: x(e), t: Date.now(), dy: 0, on: false, head: y(e) - top < 56, atTop: p.scrollTop <= 0};
  }, {passive: true});
  p.addEventListener('touchmove', e => {
    if (!g) return;
    const dy = y(e) - g.y, dx = x(e) - g.x;
    if (!g.on) {
      if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
      // 아래로, 세로 방향이고, (손잡이 부분이거나 목록이 맨 위)일 때만 닫기 동작 시작
      if (dy > 0 && Math.abs(dy) > Math.abs(dx) && (g.head || (g.atTop && p.scrollTop <= 0))) {
        g.on = true; document.activeElement?.blur?.();
      } else { g = null; return; }
    }
    e.preventDefault();
    g.dy = Math.max(0, y(e) - g.y);
    p.style.transition = 'none';
    p.style.transform = `translateY(${g.dy}px)`;
  }, {passive: false});
  const end = () => {
    if (!g) return;
    const {on, dy, t} = g; g = null;
    if (!on) return;
    const fast = dy / Math.max(1, Date.now() - t) > 0.6;
    p.style.transition = 'transform .2s ease-out';
    if (dy > 110 || (fast && dy > 40)) {
      p.style.transform = 'translateY(100%)';
      setTimeout(() => { p.style.transition = ''; dismissSheet(); }, 200);
    } else {
      p.style.transform = '';
      setTimeout(() => { p.style.transition = ''; }, 220);
    }
  };
  p.addEventListener('touchend', end);
  p.addEventListener('touchcancel', end);
}

let confirmFn = null;
export function ask(text, ok, fn, danger = true) {
  confirmFn = fn;
  openSheet(`<h3>${esc(text)}</h3><div class="row"><button class="btn ${danger ? 'danger' : 'pri'}" data-act="confirmOk">${esc(ok)}</button><button class="btn" data-act="close">취소</button></div>`);
}
export function takeConfirm() { const f = confirmFn; confirmFn = null; return f; }

let toastT, toastFn = null;
/** action: {label, fn} 을 주면 버튼이 달린 알림(예: 실행 취소)을 6초간 띄운다 */
export function toast(t, action) {
  const el = $('#toast');
  toastFn = action ? action.fn : null;
  el.innerHTML = esc(t) + (action ? `<button data-act="toastAct">${esc(action.label)}</button>` : '');
  el.classList.toggle('act', !!action);
  el.classList.add('on'); clearTimeout(toastT);
  toastT = setTimeout(hideToast, action ? 6000 : 2200);
}
export function hideToast() { const el = $('#toast'); el.classList.remove('on', 'act'); toastFn = null; }
export function runToastAction() { const f = toastFn; hideToast(); f && f(); }
