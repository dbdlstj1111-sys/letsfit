// 잠금화면 휴식 알림 (웹 푸시). 서버: push-worker/ (Cloudflare Worker)
// 휴식이 시작되면 서버에 "끝나는 시각에 알려줘"를 예약하고, 끝나기 전에 앱을 보고 있으면 취소한다
// (앱이 켜져 있으면 앱 안의 비프음이 울리므로 알림이 두 번 오지 않게).
import { S, touchMeta } from './state.js';
import { R } from './timer.js';
import { kvGet, kvSet } from './storage.js';

export const PUSH_URL = 'https://letsfit-push.dbdlstj135.workers.dev';
const VAPID_PUBLIC = 'BNsDIvP98EeyJSuBVtsUiFWvDXTadDV_lPazH3WBeiYzHWUbxs9JFCUXDeyAGjHo_ya-rQuCDlnocb5jdxP5dIE';
const VISIBLE_CANCEL_MS = 4000; // 앱을 보고 있으면 끝나기 4초 전에 서버 예약 취소

let endpoint = null, scheduledAt = null, lastTry = 0, busy = false;

export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const LEAD_OPTS = [0, 3, 5, 10, 15];
export const DEFAULT_LEAD = 5;
/** 휴식이 끝나기 몇 초 전에 잠금화면 알림을 보낼지 */
export const pushLead = () => { const v = S.meta.settings.pushLead; return v == null ? DEFAULT_LEAD : +v; };
export const pushOn = () => !!(S.meta.settings.push && endpoint);
export function pushState() {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return pushOn() ? 'on' : 'off';
}

export async function initPush() {
  endpoint = (await kvGet('pushEndpoint')) || null;
  if (!pushSupported() || !S.meta.settings.push) return;
  // 구독이 바뀌었으면(iOS가 갱신한 경우) 새 endpoint로 교체
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && sub.endpoint !== endpoint) { endpoint = sub.endpoint; await kvSet('pushEndpoint', endpoint); }
    if (!sub) endpoint = null;
  } catch (e) {}
}

const b64ToBytes = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); const raw = atob(s + '='.repeat((4 - s.length % 4) % 4)); return Uint8Array.from(raw, c => c.charCodeAt(0)); };

/** 설정에서 켜기: 반드시 버튼 탭에서 바로 호출 (iOS는 사용자 동작 직후에만 권한을 물어봄) */
export async function enablePush() {
  if (!pushSupported()) return '이 기기에서는 지원되지 않아요. 홈 화면에 추가한 앱에서 켜 주세요';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return '알림이 허용되지 않았어요. 설정 앱 → 알림 → LETS FIT에서 허용해 주세요';
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC)});
    endpoint = sub.endpoint; await kvSet('pushEndpoint', endpoint);
    S.meta.settings.push = true; touchMeta();
    return null;
  } catch (e) { return '알림 등록에 실패했어요. 인터넷 연결을 확인해 주세요'; }
}

export async function disablePush() {
  S.meta.settings.push = false; touchMeta();
  if (scheduledAt) await send('/cancel', {});
  scheduledAt = null;
}

async function send(path, extra) {
  const res = await fetch(PUSH_URL + path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({endpoint, ...extra}), keepalive: true});
  if (!res.ok) throw new Error(res.status);
}

/** 타이머 상태에 맞춰 서버 예약을 맞춘다. 타이머가 돌 때(0.25초마다)와 앱을 내리거나 다시 볼 때 호출 */
export function syncPush() {
  if (!pushOn() || busy) return;
  const r = R.rest;
  const now = Date.now();
  const left = r ? r.endAt - now : 0;
  // 앱으로 돌아오는 시간을 감안해 설정한 초만큼 미리 알린다
  const pushAt = r ? r.endAt - pushLead() * 1000 : 0;
  const want = !!r && !r.fired && !r.pauseStart && left > 0 && (document.hidden || pushAt - now > VISIBLE_CANCEL_MS);
  const at = want ? pushAt : null;
  if (at === scheduledAt) return;
  if (Date.now() - lastTry < 3000 && at) return; // 실패 후 너무 자주 다시 시도하지 않게
  lastTry = Date.now(); busy = true;
  const job = at ? send('/schedule', {in: Math.max(0, at - Date.now())}) : send('/cancel', {});
  job.then(() => { scheduledAt = at; }).catch(() => {}).finally(() => { busy = false; });
}
