// ใช้งานแบบไม่ต่ออินเทอร์เน็ต (Service Worker)
// - เปิดเว็บครั้งแรกตอนต่อเน็ต: เก็บหน้าเว็บ สคริปต์ ตัวตรวจใบหน้า และตัวแปลง HEIC ไว้ในเครื่อง
// - ครั้งต่อไปไม่มีเน็ตก็เปิดและคัดรูปได้ครบ
// - ไฟล์ของเว็บ: ลองโหลดจากเน็ตก่อน (ได้รุ่นล่าสุดเสมอ) ถ้าไม่มีเน็ตค่อยใช้ที่เก็บไว้
// - ไฟล์ใน vendor/ ไม่เปลี่ยน (แยกโฟลเดอร์ตามเวอร์ชันไม่ได้ จึงเปลี่ยนชื่อ VENDOR เมื่ออัปเดตไลบรารี): ใช้ที่เก็บไว้ก่อน
const SHELL = 'pcsk-shell-v1';   // เปลี่ยนเลขเมื่อเพิ่ม/ลบไฟล์ในรายการด้านล่าง
const VENDOR = 'pcsk-vendor-mp0.10.14-heic0.0.4-zip3.10.1';
const FONTS = 'pcsk-fonts-v1';
const SHELL_FILES = [
  './', 'index.html', 'cull.html',
  'css/style.css', 'css/cull.css', 'css/welcome.css',
  'js/config.js', 'js/cull.js', 'js/cull-core.js', 'js/cull-worker.js', 'js/enhance.js', 'js/faces.js',
  'js/heic.js', 'js/offline.js', 'js/render-worker.js', 'js/store.js', 'js/watermark.js',
  'img/logo.webp', 'img/pcsk-photo.webp',
  'vendor/jszip/jszip.min.js'
];
// ไฟล์ใหญ่ (ราว 14 MB) โหลดเก็บไว้ทันทีตอนติดตั้ง ถ้าไม่สำเร็จจะเก็บเองตอนถูกใช้ครั้งแรก
const VENDOR_FILES = [
  'vendor/mediapipe/vision_bundle.mjs',
  'vendor/mediapipe/wasm/vision_wasm_internal.js',
  'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'vendor/mediapipe/face_landmarker.task',
  'vendor/heic2any/heic2any.min.js'
];

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const shell = await caches.open(SHELL);
    await shell.addAll(SHELL_FILES.map(u => new Request(u, { cache: 'reload' })));
    const vendor = await caches.open(VENDOR);
    await Promise.all(VENDOR_FILES.map(async u => {
      if (await vendor.match(u)) return;
      try { await vendor.add(new Request(u, { cache: 'reload' })); } catch (err) { /* เก็บทีหลังตอนใช้งาน */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keep = [SHELL, VENDOR, FONTS];
    for (const k of await caches.keys()) if (k.startsWith('pcsk-') && !keep.includes(k)) await caches.delete(k);
    await self.clients.claim();
  })());
});

async function cacheFirst(req, name) {
  const hit = await caches.match(req); // ทุกที่เก็บ (jszip อยู่ใน SHELL)
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') (await caches.open(name)).put(req, res.clone());
  return res;
}

async function networkFirst(req, isNav) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(req);
    if (res.ok && !req.url.includes('?')) cache.put(req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(req, { ignoreSearch: true }) ||
      (isNav && (await cache.match(new URL(req.url).pathname.endsWith('/') ? 'index.html' : 'cull.html')));
    if (hit) return hit;
    throw err;
  }
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (url.pathname.includes('/vendor/')) e.respondWith(cacheFirst(req, VENDOR));
    else e.respondWith(networkFirst(req, req.mode === 'navigate'));
  } else if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    e.respondWith(cacheFirst(req, FONTS).catch(() => new Response('', { status: 504 })));
  }
});

// หน้าเว็บถามว่าพร้อมใช้งานแบบออฟไลน์หรือยัง
self.addEventListener('message', e => {
  if (!e.data || e.data.type !== 'offline-status') return;
  e.waitUntil((async () => {
    const vendor = await caches.open(VENDOR);
    const have = await Promise.all(VENDOR_FILES.map(u => vendor.match(u)));
    e.source.postMessage({ type: 'offline-status', ready: have.every(Boolean) });
  })());
});
