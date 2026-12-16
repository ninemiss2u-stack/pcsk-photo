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

## พฤติกรรมสำคัญ
- บันทึกรูป: Android ดาวน์โหลดทีละไฟล์ / iPhone-iPad ส่งเข้าแอปรูปภาพทีละชุด (`navigator.share` ต้องเรียกในจังหวะที่กด) / คอมใช้บันทึกลงโฟลเดอร์ (showDirectoryPicker)
- Wake Lock กันจอดับขณะวิเคราะห์/บันทึก และเตือนก่อนออกจากหน้าเฉพาะตอนกำลังทำงาน

## ทดสอบ
- `python3 -m http.server 8765` แล้วรันสคริปต์ Playwright
- CDN (jsdelivr/cdnjs) ถูกบล็อกในเครื่องทดสอบ ให้ stub `window.PCSKFaces` และ mock `navigator.share`

## งานที่ยังเหลือ (ทำหรือไม่ก็ได้)
1. รูปเกิน 1,000 รูป หน้าจอหน่วง (`renderList` สร้างตารางใหม่ทั้งหมดทุกครั้ง)
2. ใส่ SRI ให้สคริปต์จาก CDN
3. การ์ดรูปกดด้วยคีย์บอร์ดไม่ได้
4. ต้องต่อเน็ตเพื่อโหลดโมเดลตรวจหน้าและตัวแปลง HEIC
5. นาฬิกากล้องหลายตัวไม่ตรงกัน ทำให้จัดกลุ่มเพี้ยน

## กติกาการทำงาน
- ตอบภาษาไทย สั้น ๆ
- พัฒนาบน branch `claude/...` แล้ว fast-forward เข้า main ได้เลยโดยไม่ต้องถามซ้ำ
- commit message ภาษาไทย
