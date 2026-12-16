// ลงทะเบียน Service Worker (sw.js) ให้เปิดเว็บและคัดรูปได้แม้ไม่มีอินเทอร์เน็ต
// และบอกสถานะในหน้าเว็บ (ถ้ามีช่อง #offlineNote)
(function () {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  const note = () => document.getElementById('offlineNote');
  const show = text => { const n = note(); if (n) { n.textContent = text; n.hidden = !text; } };
  navigator.serviceWorker.addEventListener('message', e => {
    if (!e.data || e.data.type !== 'offline-status') return;
    if (!navigator.onLine) show('ไม่ได้ต่ออินเทอร์เน็ต: ใช้งานแบบออฟไลน์ คัดรูป ตรวจใบหน้า และแปลง HEIC ได้ตามปกติ');
    else show(e.data.ready ? '✓ พร้อมใช้งานแบบไม่ต่ออินเทอร์เน็ตในเครื่องนี้แล้ว' : '');
  });
  const ask = () => navigator.serviceWorker.ready.then(r => r.active && r.active.postMessage({ type: 'offline-status' }));
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then(ask).catch(e => console.warn('ใช้งานออฟไลน์ไม่ได้', e));
  });
  window.addEventListener('online', ask);
  window.addEventListener('offline', ask);
})();
