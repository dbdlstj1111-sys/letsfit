// LETS FIT 휴식 알림 서버 (Cloudflare Worker + Durable Object)
// 앱이 "이 시각에 알려줘"라고 보내면 그 시각에 아이폰으로 웹 푸시를 보낸다.
// 푸시에는 내용(payload)을 싣지 않는다 → 암호화가 필요 없고, 알림 문구는 앱의 서비스 워커가 정한다.
//
// POST /schedule {endpoint, in}  in = 지금부터 몇 ms 뒤에 알림
// POST /cancel   {endpoint}
// 비밀값: VAPID_PRIVATE_JWK (wrangler secret), 공개키: VAPID_PUBLIC (wrangler.toml)

import { DurableObject } from 'cloudflare:workers';

const ALLOWED_ORIGINS = ['https://dbdlstj1111-sys.github.io', 'http://localhost:4173', 'http://localhost:5173'];
// 브라우저 푸시 서비스만 허용 (아무 주소로나 요청을 보내는 데 악용되지 않도록)
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const MAX_AHEAD = 60 * 60 * 1000; // 1시간 이후 예약은 거절

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin',
    };
    if (req.method === 'OPTIONS') return new Response(null, {status: 204, headers: cors});
    const url = new URL(req.url);
    if (req.method !== 'POST' || !['/schedule', '/cancel'].includes(url.pathname)) return new Response('LETS FIT push', {status: 404, headers: cors});

    let body;
    try { body = await req.json(); } catch (e) { return new Response('bad json', {status: 400, headers: cors}); }
    const endpoint = String(body.endpoint || '');
    let host;
    try { const u = new URL(endpoint); if (u.protocol !== 'https:') throw 0; host = u.hostname; } catch (e) { return new Response('bad endpoint', {status: 400, headers: cors}); }
    if (!PUSH_HOSTS.some(r => r.test(host))) return new Response('push host not allowed', {status: 400, headers: cors});

    // 구독(endpoint)마다 Durable Object 하나: 알람 하나만 유지
    const stub = env.REST_ALARM.get(env.REST_ALARM.idFromName(endpoint));
    if (url.pathname === '/cancel') { await stub.cancel(); return new Response('ok', {headers: cors}); }

    // in = 지금부터 몇 ms 뒤 (기기 시계가 틀려도 정확하도록 절대 시각 대신 남은 시간을 받는다)
    const delay = Number(body.in);
    if (!Number.isFinite(delay) || delay < 0 || delay > MAX_AHEAD) return new Response('bad time', {status: 400, headers: cors});
    await stub.schedule(endpoint, Date.now() + delay);
    return new Response('ok', {headers: cors});
  },
};


export class RestAlarm extends DurableObject {
  async schedule(endpoint, at) {
    await this.ctx.storage.put('endpoint', endpoint);
    await this.ctx.storage.setAlarm(at);
  }
  async cancel() {
    await this.ctx.storage.deleteAlarm();
  }
  async alarm() {
    const endpoint = await this.ctx.storage.get('endpoint');
    if (!endpoint) return;
    const res = await sendPush(endpoint, this.env);
    // 확인용 로그 (wrangler tail): 201이면 푸시 서비스가 받아들인 것
    console.log('push', new URL(endpoint).hostname, res.status, res.status >= 400 ? await res.text() : '');
    // 404/410: 구독이 사라짐 → 기록 삭제
    if (res.status === 404 || res.status === 410) await this.ctx.storage.deleteAll();
  }
}

/* ---------- VAPID 서명 (ES256) ---------- */
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = s => b64u(new TextEncoder().encode(s));

async function vapidJWT(aud, env) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), {name: 'ECDSA', namedCurve: 'P-256'}, false, ['sign']);
  const head = b64uStr(JSON.stringify({typ: 'JWT', alg: 'ES256'}));
  const body = b64uStr(JSON.stringify({aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: 'https://dbdlstj1111-sys.github.io/letsfit/'}));
  const sig = await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, key, new TextEncoder().encode(head + '.' + body));
  return head + '.' + body + '.' + b64u(sig); // WebCrypto 서명은 JWT가 요구하는 r||s 형식 그대로
}

async function sendPush(endpoint, env) {
  const jwt = await vapidJWT(new URL(endpoint).origin, env);
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      'TTL': '120',            // 2분 안에 못 보내면 버림 (늦은 휴식 알림은 의미 없음)
      'Urgency': 'high',
      'Topic': 'rest',         // 같은 주제의 이전 알림을 대체
      'Authorization': `vapid t=${jwt}, k=${env.VAPID_PUBLIC}`,
      'Content-Length': '0',
    },
  });
}
