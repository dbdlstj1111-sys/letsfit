// 서비스 워커에 추가되는 휴식 알림 처리 (vite.config.js의 workbox.importScripts로 불러옴)
// 서버는 내용 없는 푸시를 보내고, 알림 문구는 여기서 정한다.

// 앱 설정의 '미리 알림(초)'을 IndexedDB에서 읽는다 (없으면 기본 5초)
function readLead() {
  return new Promise(resolve => {
    try {
      const req = indexedDB.open('letsfit');
      req.onerror = () => resolve(5);
      req.onsuccess = () => {
        const db = req.result;
        try {
          const g = db.transaction('meta').objectStore('meta').get('meta');
          g.onsuccess = () => { const v = g.result && g.result.settings && g.result.settings.pushLead; db.close(); resolve(v == null ? 5 : +v); };
          g.onerror = () => { db.close(); resolve(5); };
        } catch (e) { db.close(); resolve(5); }
      };
    } catch (e) { resolve(5); }
  });
}

self.addEventListener('push', event => {
  event.waitUntil(readLead().then(lead => self.registration.showNotification(
    lead > 0 ? `휴식 ${lead}초 남았어요 💪` : '휴식 끝! 💪',
    {
      body: lead > 0 ? '앱으로 돌아가면 딱 맞게 끝나요. 다음 세트를 준비하세요' : '다음 세트를 시작하세요',
      tag: 'letsfit-rest',
      renotify: true,
      icon: 'pwa-192.png',
      badge: 'pwa-192.png',
    })));
});

// 알림을 누르면 열려 있는 앱으로 돌아가거나 새로 연다
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    for (const c of all) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow(self.registration.scope);
  })());
});
