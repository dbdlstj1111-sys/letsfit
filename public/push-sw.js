// 서비스 워커에 추가되는 휴식 알림 처리 (vite.config.js의 workbox.importScripts로 불러옴)
// 서버는 내용 없는 푸시를 보내고, 알림 문구는 여기서 정한다.
// 알림은 실제 종료 2초 전에 오지만(앱으로 돌아오는 시간 감안), 문구는 '휴식 끝'으로 보여 준다.
self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('휴식 끝! 💪', {
    body: '다음 세트를 시작하세요',
    tag: 'letsfit-rest',
    renotify: true,
    icon: 'pwa-192.png',
    badge: 'pwa-192.png',
  }));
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
