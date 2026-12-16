# ไลบรารีภายนอก (เก็บไว้ในเว็บเอง เพื่อใช้งานได้แม้ไม่มีอินเทอร์เน็ต)

ไฟล์ทั้งหมดคัดลอกมาจากแพ็กเกจ npm ตามเวอร์ชันด้านล่างโดยไม่แก้ไข และตรวจ SRI (sha384) ก่อนใช้
(ค่า hash อยู่ใน `js/faces.js`, `js/heic.js`, `cull.html`) ถ้าอัปเดตเวอร์ชัน ต้องคำนวณ hash ใหม่
และเปลี่ยนชื่อ `VENDOR` ใน `sw.js`

| โฟลเดอร์ | แพ็กเกจ | สัญญาอนุญาต |
|---|---|---|
| `mediapipe/` | `@mediapipe/tasks-vision@0.10.14` (vision_bundle.mjs, wasm/) + โมเดล `face_landmarker.task` (float16/1 จาก storage.googleapis.com/mediapipe-models) | Apache-2.0 |
| `heic2any/` | `heic2any@0.0.4` (dist/heic2any.min.js) | MIT |
| `jszip/` | `jszip@3.10.1` (dist/jszip.min.js) | MIT หรือ GPL-3.0 (ใช้แบบ MIT) |

คำนวณ hash: `openssl dgst -sha384 -binary FILE | base64`
