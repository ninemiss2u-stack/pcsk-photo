// จำผลการคัดไว้ในเครื่องนี้ (IndexedDB) เผื่อแท็บถูกปิด/รีเฟรช หรือเปิดรูปชุดเดิมอีกครั้ง
// - photos: ผลวิเคราะห์ + ผลตรวจใบหน้า + รูปย่อ ของแต่ละไฟล์ เปิดชุดเดิมซ้ำจึงไม่ต้องวิเคราะห์ใหม่
// - picks: รูปที่ผู้ใช้กดเลือก เก็บ / คัดออก เอง
// ข้อมูลอยู่ในเบราว์เซอร์นี้เท่านั้น ไม่ได้ส่งไปไหน และลบอัตโนมัติเมื่อเกิน 30 วัน
// ถ้าเบราว์เซอร์ไม่ให้ใช้ (เช่น โหมดส่วนตัวบางรุ่น) ทุกฟังก์ชันจะไม่ทำอะไร และโปรแกรมทำงานได้ตามปกติ
(function (root) {
  const DB = 'pcsk-cull', VER = 1;
  // เปลี่ยนเลขนี้เมื่อวิธีวิเคราะห์ใน cull-core.js / faces.js เปลี่ยน ผลเก่าจะไม่ถูกนำมาใช้
  const ANALYSIS_VER = 2; // 2: เปลี่ยนกุญแจไฟล์ไม่ใช้เวลาแก้ไข
  const KEEP_DAYS = 30;

  let dbp = null, usable = false;
  function open() {
    if (!dbp) {
      dbp = new Promise((res, rej) => {
        if (!root.indexedDB) return rej(new Error('no indexedDB'));
        const rq = root.indexedDB.open(DB, VER);
        rq.onupgradeneeded = () => {
          const db = rq.result;
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'key' });
          if (!db.objectStoreNames.contains('picks')) db.createObjectStore('picks', { keyPath: 'key' });
        };
        rq.onsuccess = () => res(rq.result);
        rq.onerror = () => rej(rq.error);
        rq.onblocked = () => rej(new Error('blocked'));
      }).then(db => { usable = true; return db; })
        .catch(e => { console.warn('จำผลการคัดไว้ในเครื่องไม่ได้', e); return null; });
    }
    return dbp;
  }
  const done = tx => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });

  // กุญแจของไฟล์: ตำแหน่ง + ขนาด (ขนาดไฟล์ JPEG/RAW ละเอียดถึงไบต์ รูปต่างกันแทบไม่มีทางเท่ากัน)
  // ไม่ใช้เวลาแก้ไขไฟล์ เพราะ iPhone/iPad ให้เวลาเป็นตอนกดเลือกรูป ทำให้เลือกรูปชุดเดิมแล้วจำไม่ได้
  // ผลวิเคราะห์ใส่เลขรุ่นของวิธีวิเคราะห์นำหน้า ส่วนการเลือกเองของผู้ใช้ไม่ขึ้นกับรุ่น
  const keyOf = (path, f) => `${path}|${f.size}`;
  const PREFIX = ANALYSIS_VER + '|';

  async function getMany(name, keys) {
    const out = new Map();
    const db = await open();
    if (!db || !keys.length) return out;
    try {
      const tx = db.transaction(name, 'readonly'), st = tx.objectStore(name);
      await Promise.all(keys.map(k => new Promise(res => {
        const rq = st.get(k);
        rq.onsuccess = () => { if (rq.result) out.set(k, rq.result); res(); };
        rq.onerror = () => res();
      })));
    } catch (e) { console.warn('อ่านผลที่จำไว้ไม่ได้', e); }
    return out;
  }
  async function write(name, fn) {
    const db = await open();
    if (!db) return;
    try {
      const tx = db.transaction(name, 'readwrite');
      fn(tx.objectStore(name));
      await done(tx);
    } catch (e) { console.warn('จำผลการคัดไม่ได้ (พื้นที่ในเครื่องอาจเต็ม)', e); }
  }

  // ผลวิเคราะห์: { key, r (ค่าที่วัดได้ รวมรูปย่อ), faces (ผลตรวจใบหน้า หรือ null), at }
  async function getPhotos(keys) {
    const m = await getMany('photos', keys.map(k => PREFIX + k));
    return new Map([...m].map(([k, v]) => [k.slice(PREFIX.length), v]));
  }
  const putPhoto = rec => write('photos', st => st.put(Object.assign({ at: Date.now() }, rec, { key: PREFIX + rec.key })));

  // การเลือกเอง: { key, keep, at }
  const getPicks = keys => getMany('picks', keys);
  const setPick = (key, keep) => write('picks', st => { if (keep === null) st.delete(key); else st.put({ key, keep, at: Date.now() }); });
  const clearPicks = keys => write('picks', st => keys.forEach(k => st.delete(k)));

  // ลบข้อมูลที่เก่ากว่า KEEP_DAYS วัน หรือมาจากวิธีวิเคราะห์รุ่นเก่า
  async function prune() {
    const db = await open();
    if (!db) return;
    const old = Date.now() - KEEP_DAYS * 864e5;
    for (const name of ['photos', 'picks']) {
      try {
        const tx = db.transaction(name, 'readwrite');
        const rq = tx.objectStore(name).openCursor();
        rq.onsuccess = () => {
          const c = rq.result;
          if (!c) return;
          if (c.value.at < old || (name === 'photos' && !String(c.value.key).startsWith(PREFIX))) c.delete();
          c.continue();
        };
        await done(tx);
      } catch (e) { /* ลบไม่ได้ก็ไม่เป็นไร */ }
    }
  }

  root.PCSKStore = { usable: () => usable, keyOf, getPhotos, putPhoto, getPicks, setPick, clearPicks, prune };
})(window);
