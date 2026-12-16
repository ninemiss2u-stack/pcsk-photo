// ปรับภาพเบื้องหลังตอนบันทึก: เปิดรูปเต็มขนาด ย่อตามข้อจำกัดของเครื่อง และปรับแสง/สี
// งานหนักทั้งหมดทำที่นี่ หน้าเว็บจึงไม่ค้างระหว่างบันทึก (ลายน้ำวาดต่อในหน้าเว็บ เพราะต้องใช้ฟอนต์และโลโก้)
importScripts('enhance.js');

self.onmessage = async e => {
  const { id, file, enhance, maxPixels } = e.data;
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('no OffscreenCanvas');
    let bmp;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (err) { bmp = await createImageBitmap(file); }
    const k = Math.min(1, Math.sqrt(maxPixels / (bmp.width * bmp.height)));
    const w = Math.max(1, Math.floor(bmp.width * k)), h = Math.max(1, Math.floor(bmp.height * k));
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: !!enhance });
    if (!ctx) throw new Error('no 2d context');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    if (enhance) self.PCSKEnhance.apply(ctx, w, h, enhance);
    const out = c.transferToImageBitmap();
    self.postMessage({ id, ok: true, bmp: out }, [out]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
