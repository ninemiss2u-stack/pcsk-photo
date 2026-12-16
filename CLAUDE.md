# PCSK PHOTO — โปรแกรมคัดรูป โรงเรียนประชาสงเคราะห์วิทยา

- เว็บ: https://pcskphotoselection.vercel.app (Vercel static, project `prj_14LOhDBDa23cSOfXvQNa0VR6J1gN`, team `team_q4Dls0ZkhCZP5xC5NVGj1rub`) push เข้า main แล้ว Vercel deploy เอง
- JS ล้วน ไม่มี build ทำงานในเบราว์เซอร์ทั้งหมด ไม่มีเซิร์ฟเวอร์

## ไฟล์หลัก
- `cull.html` + `js/cull.js`: หน้าคัดรูป วิเคราะห์ จัดกลุ่ม (ห่างกันไม่เกิน 15 นาที) จัดอันดับ บันทึกรูป
- `js/cull-core.js` + `js/cull-worker.js`: วิเคราะห์ความคม/แสงใน Web Worker
- `js/faces.js`: MediaPipe ตรวจหลับตา/โฟกัสหน้า (นับเฉพาะหน้าหลัก)
- `js/watermark.js` + `js/render-worker.js` + `js/enhance.js`: ปรับภาพ ใส่ลายน้ำ เรนเดอร์ใน worker (iPhone จำกัดภาพที่ 16MP)
- `js/heic.js`: แปลง HEIC (Safari ใช้ตัวถอดรหัสในเครื่องก่อน ถ้าไม่ได้ค่อยใช้ heic2any)
- `js/store.js`: IndexedDB จำผลวิเคราะห์และการเลือกด้วยมือ (กุญแจ = path|size; เปลี่ยนวิธีวิเคราะห์เมื่อไรให้เพิ่ม `ANALYSIS_VER`)
- `js/config.js`: ชื่อโรงเรียน + ข้อความลายน้ำ
- `sw.js` + `js/offline.js`: ใช้งานออฟไลน์ (หน้าเว็บ/สคริปต์ = เน็ตก่อนแล้วค่อยใช้ที่เก็บไว้, `vendor/` = ใช้ที่เก็บไว้ก่อน) เพิ่ม/ลบไฟล์ของเว็บต้องแก้ `SHELL_FILES` และเพิ่มเลข `SHELL`
- `vendor/`: MediaPipe + โมเดลตรวจหน้า, heic2any, jszip เก็บในเว็บเอง ไม่พึ่ง CDN (ดู `vendor/README.md`)

## พฤติกรรมสำคัญ
- บันทึกรูป: Android ดาวน์โหลดทีละไฟล์ / iPhone-iPad ส่งเข้าแอปรูปภาพทีละชุด (`navigator.share` ต้องเรียกในจังหวะที่กด) / คอมใช้บันทึกลงโฟลเดอร์ (showDirectoryPicker)
- รายการรูปสร้างการ์ดทีละก้อน (48 รูป) เฉพาะส่วนที่ใกล้เห็นบนจอ (IntersectionObserver) ใช้ `cardEl(id)` เมื่อต้องการการ์ดที่อาจยังไม่ถูกสร้าง
- การ์ดใช้คีย์บอร์ดได้ (roving tabindex): ลูกศร/Home/End เลื่อน, Enter/Space สลับ, Z ดูภาพใหญ่
- ไฟล์ใน `vendor/` ตรวจ SRI (sha384) ทุกไฟล์: jszip, heic2any ใช้ attribute `integrity`; MediaPipe โหลดด้วย `fetch(..., {integrity})` แล้วส่งเป็น blob URL/buffer (`js/faces.js`) ถ้าเปลี่ยนเวอร์ชันต้องคำนวณ hash ใหม่ และเปลี่ยนชื่อ `VENDOR` ใน `sw.js`
- กล้องหลายตัว: อ่านยี่ห้อ/รุ่น/เลขท้ายตัวกล้องจาก EXIF (`p.cam`) เวลาในไฟล์คือ `p.shot` เวลาที่ใช้จัดกลุ่มคือ `p.time = shot + settings.clock[cam]` (จำใน localStorage) แผง "นาฬิกากล้องหลายตัว" โผล่เมื่อมี ≥2 กล้อง: ปุ่ม ±นาที/ชม., เริ่มพร้อมกล้องหลัก, หาอัตโนมัติ (หาคู่ภาพฉากเดียวกันข้ามกล้อง ต้อง ≥3 คู่ที่เวลาต่างกันใกล้กัน)
- จัดกลุ่มเทียบกับกลุ่มที่ยังเปิดอยู่ล่าสุด 8 กลุ่ม (ไม่ใช่แค่กลุ่มเดียว) รูปจากกล้องอื่นที่แทรกเข้ามาจึงไม่ตัดกลุ่ม
- Wake Lock กันจอดับขณะวิเคราะห์/บันทึก และเตือนก่อนออกจากหน้าเฉพาะตอนกำลังทำงาน

## ทดสอบ
- `python3 -m http.server 8765` แล้วรันสคริปต์ Playwright
- ไลบรารีอยู่ใน `vendor/` แล้ว ทดสอบตรวจใบหน้าจริงได้ (หรือ stub `window.PCSKFaces` ให้เร็ว) mock `navigator.share` สำหรับ iPhone
- ทดสอบออฟไลน์: เปิดหน้าแรก รอ `navigator.serviceWorker.ready` แล้ว `context.setOffline(true)`
- Safari จริง (HEIC ในเครื่อง, เมนูแชร์) ทดสอบในเครื่องนี้ไม่ได้ ให้ผู้ใช้ทำตามหัวข้อ "ทดสอบบน iPhone แบบไม่ต่อเน็ต" ใน README

## งานที่ยังเหลือ (ทำหรือไม่ก็ได้)
- (ไม่มีจากรายการเดิม)

## กติกาการทำงาน
- ตอบภาษาไทย สั้น ๆ
- พัฒนาบน branch `claude/...` แล้ว fast-forward เข้า main ได้เลยโดยไม่ต้องถามซ้ำ
- commit message ภาษาไทย
