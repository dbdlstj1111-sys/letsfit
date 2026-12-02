// 잠금화면 휴식 알림 (웹 푸시). 서버: push-worker/ (Cloudflare Worker)
// 휴식이 시작되면 서버에 "끝나기 2초 전에 알려줘"를 예약하고, 앱을 보고 있는 채로 끝나 가면 취소한다
// (앱이 켜져 있으면 앱 안의 카운트다운·종료음이 울리므로 알림이 두 번 오지 않게).
//
// 알림이 빠지지 않도록:
// - 상태가 바뀌면(세트 완료·+10초·일시정지 등) 바로 서버에 보낸다. 응답을 기다리느라 다음 변경을 막지 않는다.
// - 요청마다 순번(seq)을 붙여, 늦게 도착한 옛 요청이 새 예약을 덮어쓰지 못하게 한다(서버가 확인).
// - 앱을 내리거나 화면을 잠글 때는 sendBeacon으로 예약을 한 번 더 보낸다. iOS가 앱을 멈춰도 전송이 끝까지 간다.
// - 구독이 사라졌으면(iOS가 갱신) 다음 화면 터치 때 자동으로 다시 등록한다.
import { S, touchMeta } from './state.js';
import { R } from './timer.js';
import { kvGet, kvSet } from './storage.js';

export const PUSH_URL = 'https://letsfit-push.dbdlstj135.workers.dev';
const VAPID_PUBLIC = 'BNsDIvP98EeyJSuBVtsUiFWvDXTadDV_lPazH3WBeiYzHWUbxs9JFCUXDeyAGjHo_ya-rQuCDlnocb5jdxP5dIE';
/** 잠금화면 알림은 실제 종료 2초 전에 보낸다 (알림을 보고 앱으로 돌아오면 딱 끝나 있도록) */
const PUSH_LEAD_SEC = 2;
const VISIBLE_CANCEL_MS = 4000; // 앱을 보고 있으면 알림 시각 4초 전에 서버 예약 취소
const RETRY_MS = 3000;

let endpoint = null;
let sentAt;               // 마지막으로 서버에 보낸 예약 시각(null = 취소). undefined = 모름(실패 등) → 다시 보냄
let failedAt = 0;
let seq = 0;
export const pushLog = {last: null}; // 설정 화면 표시용 {ok, kind, time}

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const pushOn = () => !!(S.meta.settings.push && endpoint);
export function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  if (S.meta.settings.push && !endpoint) return 'lost';
  return pushOn() ? 'on' : 'off';
}

const b64ToBytes = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); const raw = atob(s + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(raw, c => c.charCodeAt(0)); };

/** 현재 구독을 확인해 endpoint를 맞춘다. 앱 시작·다시 볼 때 호출 */
export async function refreshSubscription() {
  if (endpoint == null) endpoint = (await kvGet('pushEndpoint')) || null;
  if (!pushSupported() || !S.meta.settings.push) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    const ep = sub ? sub.endpoint : null;
    if (ep !== endpoint) { endpoint = ep; sentAt = undefined; await kvSet('pushEndpoint', ep); }
  } catch (e) {}
}
export const initPush = refreshSubscription;

async function subscribe() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC)});
  endpoint = sub.endpoint; sentAt = undefined; await kvSet('pushEndpoint', endpoint);
}

/** 설정에서 켜기: 반드시 버튼 탭에서 바로 호출 (iOS는 사용자 동작 직후에만 권한을 물어봄) */
export async function enablePush() {
  if (!pushSupported()) return '이 기기에서는 지원되지 않아요. 홈 화면에 추가한 앱에서 켜 주세요';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return '알림이 허용되지 않았어요. 설정 앱 → 알림 → LETS FIT에서 허용해 주세요';
  try { await subscribe(); S.meta.settings.push = true; touchMeta(); return null; }
  catch (e) { return '알림 등록에 실패했어요. 인터넷 연결을 확인해 주세요'; }
}

export async function disablePush() {
  if (endpoint) send(null);
  S.meta.settings.push = false; touchMeta();
  sentAt = null;
}

// 구독이 사라졌으면 화면을 터치할 때(사용자 동작 직후) 조용히 다시 등록
let resubbing = false;
document.addEventListener('pointerdown', () => {
  if (resubbing || endpoint || !S.meta.settings.push || !pushSupported() || Notification.permission !== 'granted') return;
  resubbing = true;
  subscribe().catch(() => {}).finally(() => { resubbing = false; });
}, {passive: true});

/** 지금 상태에서 서버에 예약돼 있어야 할 알림 시각 (없으면 null) */
function wantedAt() {
  const r = R.rest;
  if (!r || r.fired || r.pauseStart) return null;
  const now = Date.now();
  if (r.endAt - now <= 0) return null;
  const at = r.endAt - PUSH_LEAD_SEC * 1000;
  if (!document.hidden && at - now <= VISIBLE_CANCEL_MS) return null; // 보고 있으면 앱 안 소리로 충분
  return at;
}

function body(at) {
  const s = ++seq;
  return JSON.stringify({endpoint, seq: Date.now() * 1000 + (s % 1000), ...(at != null ? {in: Math.max(0, at - Date.now())} : {})});
}

function send(at) {
  const path = at != null ? '/schedule' : '/cancel';
  const kind = at != null ? '예약' : '취소';
  sentAt = at;
  fetch(PUSH_URL + path, {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: body(at), keepalive: true})
    .then(res => { if (!res.ok) throw new Error(res.status); pushLog.last = {ok: true, kind, time: Date.now()}; })
    .catch(() => { if (sentAt === at) sentAt = undefined; failedAt = Date.now(); pushLog.last = {ok: false, kind, time: Date.now()}; });
}

/** 타이머 상태에 맞춰 서버 예약을 맞춘다. 0.25초마다, 버튼을 누른 직후, 앱을 내리거나 다시 볼 때 호출 */
export function syncPush() {
  if (!pushOn()) return;
  const at = wantedAt();
  if (at === sentAt) return;
  if (sentAt === undefined && Date.now() - failedAt < RETRY_MS) return; // 실패 직후엔 잠깐 쉬었다가 재시도
  send(at);
}

/** 앱을 내리거나 화면을 잠글 때: 예약이 필요하면 sendBeacon으로 확실히 한 번 더 보낸다 (서버는 같은 예약을 덮어써도 무해) */
export function pushOnHide() {
  if (!pushOn()) return;
  const at = wantedAt();
  if (at == null) return;
  let ok = false;
  try { ok = navigator.sendBeacon(PUSH_URL + '/schedule', new Blob([body(at)], {type: 'text/plain'})); } catch (e) {}
  if (ok) sentAt = at; else send(at);
}
