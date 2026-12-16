(function () {
  const cfg = window.APP_CONFIG || {};
  const Core = window.CullCore;
  const WM = window.PCSKWatermark;
  const $ = id => document.getElementById(id);

  const IMG_RE = /\.(jpe?g|png|webp)$/i;
  const RAW_RE = /\.(cr2|cr3|nef|nrw|arw|srf|sr2|raf|orf|rw2|pef|dng|srw|x3f)$/i;
  const VIDEO_RE = /\.(mp4|mov|avi|mts|m2ts|mkv|3gp)$/i;
  const HEIC_RE = /\.(heic|heif)$/i;

  // ความไว: h = จำนวนบิตที่ต่างกันได้ (จาก 64), c = ความต่างของสีเฉลี่ย (0-255)
  const SENS = { 1: { h: 7, c: 16, label: 'น้อย (เฉพาะภาพที่เหมือนกันมาก)' },
    2: { h: 11, c: 24, label: 'ปานกลาง' },
    3: { h: 15, c: 32, label: 'มาก (รวมภาพที่คล้ายกันด้วย)' } };
  const MAX_GAP = 15 * 60 * 1000; // ภาพที่ถ่ายห่างกันเกิน 15 นาที ไม่นับเป็นภาพซ้ำ
  // มือถือ: หน่วยความจำที่เว็บใช้ได้น้อย (iPhone ราว 1-2 GB ต่อแท็บ) ถ้าเปิดรูปเต็มขนาดพร้อมกันหลายรูป แท็บจะถูกปิด
  const MOBILE = /Android|iPad|iPhone|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  const state = {
    photos: [], byId: new Map(), raws: new Map(), groups: [], overrides: new Map(),
    settings: { keep: 1, sens: 2, dropBlur: true }, filter: 'all', view: [],
    cancelled: false, skipped: null, failed: 0, total: 0
  };
  const WM_DEFAULT = { on: true, style: 'corner', pos: 'br', size: 'm', opacity: 85 };
  const ENH_DEFAULT = { on: true, level: 'mid', look: 'natural' };
  try { Object.assign(state.settings, JSON.parse(localStorage.getItem('cull-settings') || '{}')); } catch (e) { /* ไม่มีที่เก็บก็ใช้ค่าเริ่มต้น */ }
  state.settings.wm = Object.assign({}, WM_DEFAULT, state.settings.wm);
  if (!WM.STYLES.includes(state.settings.wm.style)) state.settings.wm.style = WM_DEFAULT.style; // ค่าจากลายน้ำแบบเดิม
  state.settings.enh = Object.assign({}, ENH_DEFAULT, state.settings.enh);
  if (!PCSKEnhance.LOOKS.includes(state.settings.enh.look)) state.settings.enh.look = 'natural';
  delete state.settings.faces; // การคัดแบบมืออาชีพ (ตรวจใบหน้า) ทำงานทุกครั้ง ไม่มีให้ปิดแล้ว
  const wmOpts = () => (state.settings.wm.on ? state.settings.wm : null);
  const enhOpts = () => (state.settings.enh.on ? { level: state.settings.enh.level, look: state.settings.enh.look } : null);
  const saveSettings = () => { try { localStorage.setItem('cull-settings', JSON.stringify(state.settings)); } catch (e) { /* ignore */ } };

  // ---------- helpers ----------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = n => n.toLocaleString('th-TH');
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmtTime = t => new Date(t).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' });
  const relPath = f => f._path || f.webkitRelativePath || f.name;
  const stemKey = p => p.replace(/\.[^./\\]+$/, '').toLowerCase();
  const fmtSize = b => b > 1e9 ? 'ประมาณ ' + (b / 1e9).toFixed(1) + ' GB' : b < 1e6 ? 'ไม่ถึง 1 MB' : 'ประมาณ ' + Math.round(b / 1e6) + ' MB';

  function toast(msg, type) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast show' + (type ? ' ' + type : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.className = 'toast'; }, 4000);
  }
  // ---------- กันหน้าจอดับระหว่างทำงาน ----------
  // มือถือจะพักหน้าเว็บเมื่อจอดับหรือสลับไปแอปอื่น การวิเคราะห์/บันทึกจึงหยุดกลางคัน
  // ระหว่างที่มีงานค้างอยู่ จึงขอให้จอเปิดค้างไว้ (Screen Wake Lock) และขอใหม่ทุกครั้งที่กลับมาที่หน้านี้
  const awake = { reasons: new Set(), lock: null, pending: false, wasHidden: false };
  async function requestWake() {
    // pending: กันการขอซ้อนกันระหว่างรอคำขอแรก ไม่อย่างนั้นจะได้ lock สองอันและปล่อยได้แค่อันเดียว จอเลยไม่ดับ
    if (!awake.reasons.size || awake.lock || awake.pending || document.visibilityState !== 'visible') return;
    if (!('wakeLock' in navigator)) return;
    awake.pending = true;
    try {
      const l = await navigator.wakeLock.request('screen');
      if (!awake.reasons.size) { l.release().catch(() => {}); return; } // งานเสร็จระหว่างรอ
      awake.lock = l;
      l.addEventListener('release', () => { if (awake.lock === l) awake.lock = null; });
    } catch (e) { console.warn('เปิดจอค้างไว้ไม่ได้', e); }
    finally { awake.pending = false; }
  }
  function keepAwake(reason, on) {
    if (on) { awake.reasons.add(reason); requestWake(); }
    else {
      awake.reasons.delete(reason);
      if (!awake.reasons.size && awake.lock) { const l = awake.lock; awake.lock = null; l.release().catch(() => {}); }
    }
    $('awakeNote').hidden = !awake.reasons.has('analyze');
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (awake.reasons.size) awake.wasHidden = true; return; }
    requestWake();
    if (awake.wasHidden && awake.reasons.size) toast('กลับมาทำงานต่อแล้ว ระหว่างนี้อย่าปิดจอหรือสลับแอป งานจะได้ไม่หยุด');
    awake.wasHidden = false;
  });

  const STEPS = ['stepStart', 'stepProgress', 'stepResults'];
  function show(step) {
    STEPS.forEach(id => { $(id).hidden = id !== step; });
    keepAwake('analyze', step === 'stepProgress');
    const at = STEPS.indexOf(step);
    document.querySelectorAll('#stepper li').forEach((li, i) => {
      li.classList.toggle('on', i === at);
      li.classList.toggle('done', i < at);
    });
    window.scrollTo(0, 0);
  }
  show('stepStart');

  // ---------- ตราโรงเรียนและลายน้ำตัวอย่าง ----------
  $('schoolName').textContent = cfg.SCHOOL_NAME || 'งานประชาสัมพันธ์';
  $('footSchool').textContent = cfg.SCHOOL_NAME || '';

  const sampleScene = WM.sampleScene(1200, 800);
  const drawSample = () => WM.renderPreview($('sampleCanvas'), sampleScene, state.settings.wm.on ? state.settings.wm : WM_DEFAULT);
  drawSample();
  WM.loadLogo('img/logo.webp').then(c => {
    // ใช้ตราที่ตัดขอบเป็นวงกลมแล้วแทนไฟล์ต้นฉบับทุกจุดบนหน้า
    const url = c.toDataURL('image/png');
    document.querySelectorAll('.logo-img').forEach(img => { img.src = url; img.classList.remove('raw'); });
    drawSample();
    if (!$('stepResults').hidden) drawWmPreview();
  }).catch(e => console.warn('ตัดขอบตราโรงเรียนไม่ได้ (ควรเปิดผ่าน serve.ps1)', e));
  WM.loadMark('img/pcsk-photo.webp').then(c => {
    // โลโก้ PCSK PHOTO พื้นโปร่งใส ใช้ทั้งในลายน้ำและบนหัวส่วนต้อนรับ
    const bm = $('brandMark');
    bm.src = c.toDataURL('image/png');
    bm.hidden = false;
    $('eyebrow').hidden = true;
    drawSample();
    if (!$('stepResults').hidden) drawWmPreview();
  }).catch(e => console.warn('ใช้โลโก้ลายน้ำไม่ได้ จะใช้ลายน้ำแบบตัวอักษรแทน (ควรเปิดผ่าน serve.ps1)', e));

  // ---------- เลือกไฟล์ ----------

  $('pickFolder').onclick = () => $('folderInput').click();
  $('pickFiles').onclick = () => $('fileInput').click();
  $('folderInput').onchange = e => { const f = [...e.target.files]; e.target.value = ''; startWith(f); };
  $('fileInput').onchange = e => { const f = [...e.target.files]; e.target.value = ''; startWith(f); };

  const drop = $('drop');
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', async e => {
    const entries = [...e.dataTransfer.items].filter(i => i.kind === 'file')
      .map(i => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
    const plain = [...e.dataTransfer.files];
    startWith(entries.length ? await filesFromEntries(entries) : plain);
  });

  async function filesFromEntries(entries) {
    const out = [];
    const walk = async (entry, path) => {
      if (entry.isFile) {
        const f = await new Promise((res, rej) => entry.file(res, rej));
        f._path = path + f.name;
        out.push(f);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          for (const child of batch) await walk(child, path + entry.name + '/');
        } while (batch.length);
      }
    };
    for (const entry of entries) await walk(entry, '');
    return out;
  }

  async function startWith(files) {
    const seen = new Set();
    const images = [], heics = [];
    const skipped = { raw: 0, video: 0, heic: 0, other: 0 };
    state.raws = new Map();
    for (const f of files) {
      if (f.name.startsWith('.')) continue; // ไฟล์ระบบที่ซ่อนอยู่
      const p = relPath(f);
      const key = p + '|' + f.size;
      if (seen.has(key)) continue;
      seen.add(key);
      if (IMG_RE.test(f.name)) images.push(f);
      else if (HEIC_RE.test(f.name)) heics.push(f);
      else if (RAW_RE.test(f.name)) { skipped.raw++; state.raws.set(stemKey(p), f); }
      else if (VIDEO_RE.test(f.name)) skipped.video++;
      else skipped.other++;
    }
    if (heics.length) {
      const r = await convertHeics(heics);
      images.push(...r.out);
      skipped.heic = r.failed;
    }
    if (!images.length) {
      show('stepStart');
      toast(skipped.heic ? 'แปลงไฟล์ HEIC ไม่สำเร็จ ตรวจการเชื่อมต่ออินเทอร์เน็ตแล้วลองใหม่'
        : skipped.raw ? 'พบเฉพาะไฟล์ RAW ระบบนี้ต้องใช้ไฟล์ JPG (ตั้งกล้องให้ถ่าย RAW+JPG)'
        : 'ไม่พบไฟล์รูป JPG, PNG, WebP หรือ HEIC', 'error');
      return;
    }
    state.skipped = skipped;
    return analyzeAll(images);
  }

  // แปลงไฟล์ HEIC จาก iPhone เป็น JPG ก่อนวิเคราะห์ (กดหยุดได้ ระบบจะใช้เฉพาะไฟล์ที่แปลงแล้ว)
  async function convertHeics(list) {
    resetResults();
    show('stepProgress');
    state.cancelled = false;
    const n = list.length;
    const out = [];
    let failed = 0;
    const t0 = performance.now();
    const update = i => {
      $('pTitle').textContent = 'กำลังแปลงไฟล์ HEIC จาก iPhone...';
      $('pBar').style.width = (i / n * 100) + '%';
      $('pText').textContent = `แปลงแล้ว ${num(i)} จาก ${num(n)} ไฟล์` + (failed ? ` (แปลงไม่ได้ ${failed})` : '');
      const left = i > 1 ? (performance.now() - t0) / i * (n - i) / 1000 : 0;
      $('pEta').textContent = i > 1 && i < n ? (left > 90 ? `เหลือประมาณ ${Math.ceil(left / 60)} นาที` : `เหลือประมาณ ${Math.ceil(left)} วินาที`) : '';
    };
    update(0);
    // ไม่โหลดตัวแปลงล่วงหน้า: Safari แปลงเองได้ ตัวแปลงจะถูกโหลดเฉพาะเมื่อเบราว์เซอร์เปิด HEIC เองไม่ได้
    for (let i = 0; i < n && !state.cancelled; i++) {
      try { out.push(await PCSKHeic.toJpeg(list[i])); }
      catch (e) { failed++; console.warn('แปลง HEIC ไม่ได้', list[i].name, e); }
      update(i + 1);
    }
    return { out, failed: n - out.length };
  }

  // ---------- วิเคราะห์ (ใช้ Web Worker หลายตัวถ้าทำได้) ----------
  function makeWorkers(n) {
    const list = [];
    try { for (let i = 0; i < n; i++) list.push(new Worker('js/cull-worker.js')); }
    catch (e) { list.forEach(w => w.terminate()); return null; } // เช่น เปิดไฟล์ตรงจากเครื่อง (file://)
    return list.map(w => {
      let broken = false, seq = 0;
      const pending = new Map();
      w.onmessage = e => {
        const { id, ok, r, error } = e.data;
        const p = pending.get(id);
        if (!p) return;
        pending.delete(id);
        if (ok) p.res(r); else p.rej(new Error(error));
      };
      w.onerror = e => {
        e.preventDefault();
        broken = true;
        pending.forEach(p => p.fallback());
        pending.clear();
      };
      return {
        terminate: () => w.terminate(),
        run(file, opts) {
          if (broken) return Core.analyzeFile(file, opts);
          return new Promise((res, rej) => {
            const id = ++seq;
            pending.set(id, { res, rej, fallback: () => Core.analyzeFile(file, opts).then(res, rej) });
            w.postMessage({ id, file, opts });
          });
        }
      };
    });
  }

  // วิเคราะห์รูป และตรวจใบหน้าไปพร้อมกัน:
  // Worker หลายตัววิเคราะห์ความคม/แสง/ภาพซ้ำ (CPU) แล้วส่งรูปย่อต่อให้ตัวตรวจใบหน้าในหน้าเว็บ (GPU) ทันที
  // ไม่ต้องรอให้ขั้นแรกเสร็จทั้งหมด และไม่ต้องเปิดไฟล์รูปเต็มซ้ำเป็นรอบที่สอง
  async function analyzeAll(files) {
    resetResults();
    show('stepProgress');
    $('pTitle').textContent = 'กำลังวิเคราะห์รูปและตรวจใบหน้า...';
    state.cancelled = false;
    state.facesOff = false;
    const total = files.length;
    const results = new Array(total), faceRes = new Array(total), saved = new Array(total);
    let done = 0, failed = 0, next = 0, facesDone = 0;
    const t0 = performance.now();

    // รูปที่เคยวิเคราะห์ไว้แล้วในเครื่องนี้ ใช้ผลเดิมได้เลย (เปิดชุดเดิมซ้ำหลังแท็บถูกปิด/รีเฟรช)
    const keys = files.map(f => PCSKStore.keyOf(relPath(f), f));
    const cached = await PCSKStore.getPhotos(keys);
    const todo = [], needFaces = [];
    keys.forEach((k, i) => {
      const rec = cached.get(k);
      if (!rec || !rec.r || !rec.r.thumb) { todo.push(i); return; }
      results[i] = rec.r;
      done++;
      if (rec.faces) { faceRes[i] = rec.faces; facesDone++; saved[i] = true; }
      else needFaces.push(i); // ครั้งก่อนยังไม่ได้ตรวจใบหน้า
    });
    const reused = total - todo.length;
    // จำผลของรูปนี้ไว้ เมื่อวิเคราะห์และตรวจใบหน้าเสร็จแล้ว (final = บันทึกแม้ยังไม่ได้ตรวจใบหน้า)
    const persist = (i, final) => {
      if (saved[i] || !results[i] || (!final && faceRes[i] === undefined)) return;
      saved[i] = true;
      PCSKStore.putPhoto({ key: keys[i], r: results[i], faces: faceRes[i] || null });
    };

    // โหลดตัวตรวจใบหน้าไปพร้อมกับเริ่มวิเคราะห์
    let facesOn = true;
    const facesReady = PCSKFaces.load().catch(e => {
      console.warn('โหลดตัวตรวจใบหน้าไม่ได้', e);
      toast('โหลดตัวตรวจใบหน้าไม่สำเร็จ (ต้องต่ออินเทอร์เน็ต) จึงคัดรูปโดยไม่ตรวจหลับตา', 'error');
      facesOn = false;
      state.facesOff = true;
    });

    const update = () => {
      // แถบความคืบหน้านับทั้งสองขั้น ขั้นใบหน้าคิดเฉพาะเมื่อโหลดตัวตรวจได้
      const steps = facesOn ? total * 2 : total, did = done + (facesOn ? facesDone : 0);
      $('pBar').style.width = (did / steps * 100) + '%';
      $('pText').textContent = `วิเคราะห์แล้ว ${num(done)} จาก ${num(total)} รูป` + (failed ? ` (เปิดไม่ได้ ${failed})` : '')
        + (facesOn ? ` · ตรวจใบหน้าแล้ว ${num(facesDone)} รูป` : '');
      const elapsed = performance.now() - t0;
      if (did > 3 && did < steps) {
        const left = elapsed / did * (steps - did) / 1000;
        $('pEta').textContent = left > 90 ? `เหลือประมาณ ${Math.ceil(left / 60)} นาที` : `เหลือประมาณ ${Math.ceil(left)} วินาที`;
      } else $('pEta').textContent = '';
    };
    update();

    // คิวรูปรอตรวจใบหน้า เก็บรูปย่อไว้ไม่เกิน QMAX รูป ไม่ให้กินหน่วยความจำ (รูปละราว 7 MB)
    // ถ้าตรวจใบหน้าตามไม่ทัน รูปที่เกินจะเก็บแค่ลำดับไว้ แล้วตัวตรวจเปิดไฟล์เองภายหลัง Worker จึงไม่ต้องรอ
    const QMAX = MOBILE ? 3 : 8;
    const queue = [];
    let held = 0, wake = null, producing = true;
    const notify = () => { if (wake) { const w = wake; wake = null; w(); } };
    const faceLoop = (async () => {
      await facesReady;
      while (true) {
        if (!queue.length) {
          if (!producing || state.cancelled) break;
          await new Promise(r => { wake = r; });
          continue;
        }
        const { i, src } = queue.shift();
        if (src) held--;
        if (!facesOn || state.cancelled) { if (src && src.close) src.close(); continue; }
        try { faceRes[i] = await PCSKFaces.analyze(src || files[i]); }
        catch (e) { console.warn('ตรวจใบหน้าไม่ได้', files[i].name, e); faceRes[i] = null; }
        persist(i);
        facesDone++;
        update();
      }
      queue.splice(0).forEach(q => { if (q.src && q.src.close) q.src.close(); });
    })();

    needFaces.forEach(i => queue.push({ i, src: null }));
    if (needFaces.length) notify();
    const nWorkers = clamp((navigator.hardwareConcurrency || 4) - 1, 1, MOBILE ? 2 : 6);
    const workers = todo.length ? makeWorkers(Math.min(nWorkers, todo.length)) : [];
    const opts = { faceBmp: true };
    const loop = async analyze => {
      while (!state.cancelled && next < todo.length) {
        const i = todo[next++];
        try {
          const r = await analyze(files[i]);
          const src = r.faceBmp; delete r.faceBmp;
          results[i] = r;
          if (facesOn && !state.cancelled) {
            const keep = src && held < QMAX;
            if (keep) held++; else if (src && src.close) src.close();
            queue.push({ i, src: keep ? src : null });
            notify();
          } else if (src && src.close) src.close();
        }
        catch (e) { failed++; console.warn('analyze failed', files[i].name, e); }
        done++;
        update();
      }
    };
    await Promise.all(workers ? workers.map(w => loop(f => w.run(f, opts))) : [loop(f => Core.analyzeFile(f, opts)), loop(f => Core.analyzeFile(f, opts))]);
    if (workers) workers.forEach(w => w.terminate());
    producing = false;
    notify();
    await faceLoop;
    for (let i = 0; i < total; i++) persist(i, true);

    // ผลที่จำไว้จากรุ่นก่อนยังไม่มีชื่อกล้อง อ่านเพิ่มเฉพาะส่วนหัวไฟล์ (เร็ว ไม่ต้องวิเคราะห์ใหม่)
    await Promise.all(results.map(async (r, i) => {
      if (r && r.camera === undefined) { r.camera = (await Core.readExifFile(files[i])).camera; saved[i] = false; persist(i, true); }
    }));
    results.forEach((r, i) => {
      if (!r) return;
      const f = files[i];
      const p = Object.assign({}, r, faceRes[i] || {}, {
        id: i, file: f, name: f.name, path: relPath(f),
        shot: r.taken || f.lastModified, cam: r.camera || '', thumbUrl: URL.createObjectURL(r.thumb)
      });
      delete p.thumb;
      state.photos.push(p);
      state.byId.set(i, p);
    });
    state.failed = failed;
    state.total = total;

    if (!state.photos.length) {
      show('stepStart');
      return toast('อ่านรูปไม่ได้เลย ลองใช้ Chrome หรือ Edge รุ่นล่าสุด', 'error');
    }
    // การเลือก เก็บ / คัดออก ที่ผู้ใช้ทำไว้ครั้งก่อน
    state.photos.forEach(p => { p.key = keys[p.id]; });
    const picks = await PCSKStore.getPicks(state.photos.map(p => p.key));
    state.photos.forEach(p => { const k = picks.get(p.key); if (k) state.overrides.set(p.id, !!k.keep); });
    recompute();
    show('stepResults');
    renderAll();
    const notes = [];
    if (reused) notes.push(`ใช้ผลวิเคราะห์เดิม ${num(reused)} รูป`);
    if (picks.size) notes.push(`ใช้การเลือก เก็บ / คัดออก ที่ทำไว้ครั้งก่อน ${num(picks.size)} รูป (กด "ล้างการเลือกด้วยมือ" เพื่อเริ่มเลือกใหม่)`);
    if (notes.length) toast('จำผลไว้จากครั้งก่อน: ' + notes.join(' · '));
  }
  $('cancel').onclick = () => { state.cancelled = true; };

  function resetResults() {
    state.photos.forEach(p => URL.revokeObjectURL(p.thumbUrl));
    state.photos = [];
    state.byId = new Map();
    state.groups = [];
    state.overrides = new Map();
    state.filter = 'all';
    wmPv.id = null;
    wmPv.bmp = null;
  }

  // ---------- จัดกลุ่มและให้คะแนน ----------
  function hamming(a, b) { let d = 0; for (let i = 0; i < 64; i++) if (a[i] !== b[i]) d++; return d; }
  // เทียบสีหลังปรับความสว่างให้เท่ากัน เพื่อให้ภาพเดียวกันที่ถ่ายมืด/สว่างต่างกันยังนับเป็นภาพซ้ำ
  function colorDist(a, b) {
    const ka = 128 / Math.max(8, a.mean), kb = 128 / Math.max(8, b.mean);
    let s = 0;
    for (let i = 0; i < a.colors.length; i++) s += Math.abs(Math.min(255, a.colors[i] * ka) - Math.min(255, b.colors[i] * kb));
    return s / a.colors.length;
  }
  function isSimilar(a, b, s) {
    if (Math.abs(a.time - b.time) > MAX_GAP) return false;
    return hamming(a.hash, b.hash) <= s.h && colorDist(a, b) <= s.c;
  }
  const byTime = (a, b) => a.time - b.time || a.path.localeCompare(b.path, undefined, { numeric: true });

  function recompute() {
    const P = state.photos;
    // เวลาที่ใช้จัดกลุ่ม = เวลาในไฟล์ + ค่าชดเชยนาฬิกาของกล้องตัวนั้น
    const clock = state.settings.clock || {};
    P.forEach(p => { p.time = p.shot + (clock[p.cam] || 0); });
    // ความคมชัดเทียบกับคอนทราสต์ของภาพ เพื่อไม่ให้ภาพมืดถูกมองว่าเบลอ
    P.forEach(p => { p.focus = p.sharp / (p.std * p.std + 25); });
    const sharps = P.map(p => p.focus).sort((a, b) => a - b);
    const med = sharps[Math.floor(sharps.length / 2)];
    const p90 = sharps[Math.min(sharps.length - 1, Math.floor(sharps.length * 0.9))];
    const lp90 = Math.log1p(p90) || 1;

    // ความคมของใบหน้า เทียบกันภายในชุดเดียวกัน (เฉพาะภาพที่มีหน้าคน)
    const fs = P.filter(p => p.mainFaces).map(p => p.faceSharp).sort((a, b) => a - b);
    const lfp90 = fs.length ? Math.log1p(fs[Math.min(fs.length - 1, Math.floor(fs.length * 0.9))]) || 1 : 1;

    for (const p of P) {
      scorePro(p, { med, lp90, lfp90, n: P.length });
    }

    // จัดกลุ่มตามลำดับเวลาที่ถ่าย: ภาพที่คล้ายกับภาพล่าสุดในกลุ่มจะถูกรวมเข้ากลุ่มเดียวกัน
    // เทียบกับกลุ่มล่าสุดหลายกลุ่ม (ไม่ใช่แค่กลุ่มเดียว) เพราะรูปจากหลายกล้องสลับกันตามเวลา
    // ภาพจากกล้องอีกตัวที่แทรกมาจึงไม่ทำให้กลุ่มภาพซ้ำขาดออกจากกัน
    const s = SENS[state.settings.sens];
    const groups = [];
    let open = [];
    for (const p of [...P].sort(byTime)) {
      open = open.filter(g => p.time - g[g.length - 1].time <= MAX_GAP);
      let best = null, bestD = Infinity;
      for (let k = open.length - 1, n = 0; k >= 0 && n < 8; k--, n++) {
        const g = open[k];
        for (const q of g.slice(-4)) {
          if (!isSimilar(p, q, s)) continue;
          const d = hamming(p.hash, q.hash);
          if (d < bestD) { bestD = d; best = g; }
        }
      }
      if (best) { best.push(p); open.splice(open.indexOf(best), 1); open.push(best); }
      else { const g = [p]; groups.push(g); open.push(g); }
    }

    // เลือกภาพในกลุ่มแบบช่างภาพ: ภาพที่ทุกคนลืมตาและไม่เบลอมาก่อน แม้คะแนนรวมจะต่ำกว่าเล็กน้อย
    // (หลับตา 1 คน เทียบเท่าคะแนนต่างกัน 20 แต้ม ถ้าภาพที่ลืมตาแย่กว่านั้นมาก ก็ยังเลือกภาพที่ดีกว่า)
    const rankKey = p => p.score - 20 * (p.closed || 0) - (p.blurry ? 30 : 0);
    groups.forEach((g, gi) => {
      const ranked = [...g].sort((a, b) => rankKey(b) - rankKey(a) || b.score - a.score);
      let kept = 0;
      ranked.forEach((p, ri) => {
        p.group = gi;
        p.best = g.length > 1 && ri === 0;
        let auto = true, reason = '';
        if (state.settings.dropBlur && p.blurry) { auto = false; reason = 'ภาพเบลอ'; }
        else if (kept >= state.settings.keep) { auto = false; reason = p.closed ? 'มีคนหลับตา และมีภาพที่ดีกว่าในกลุ่มนี้' : 'ภาพซ้ำ มีภาพที่ดีกว่าในกลุ่มนี้'; }
        if (auto) kept++;
        p.auto = auto;
        p.reason = reason;
        p.keep = state.overrides.has(p.id) ? state.overrides.get(p.id) : auto;
      });
    });
    state.groups = groups;
  }

  // ---------- ให้คะแนนแบบช่างภาพมืออาชีพ 5 ด้าน ----------
  // คะแนนแต่ละด้าน 0-1 แล้วถ่วงน้ำหนักรวมเป็น 0-100 พร้อมรายการปัญหา (sev 2 = ควรตรวจ, 1 = เล็กน้อย) และจุดเด่น
  function scorePro(p, ctx) {
    const issues = [], goods = [];
    // short = ป้ายสั้นบนรูปย่อ, text = คำอธิบายเต็มตอนดูภาพใหญ่
    const SHORT = [['หน้าคนมืด', 'หน้ามืด'], ['หน้าคนสว่าง', 'หน้าสว่างจ้า'], ['โฟกัส', 'โฟกัสหลุด'], ['สั่นไหว', 'ภาพสั่น'], ['เอียง', 'ภาพเอียง'], ['ถูกตัด', 'หน้าถูกตัด'],
      ['ชิดขอบ', 'ชิดขอบ'], ['เล็กมาก', 'ตัวแบบเล็ก'], ['หันหน้า', 'หันหน้าหนี'], ['พูด', 'อ้าปาก'], ['noise', 'noise สูง'], ['จ้า', 'แสงรบกวน']];
    const add = (sev, text) => issues.push({ sev, text, short: (SHORT.find(([k]) => text.includes(k)) || [, text])[1] });
    const deg = Math.abs(p.tilt || 0);

    // 1) ความคมชัดและโฟกัส
    const sharpN = Math.min(1, Math.log1p(p.focus) / ctx.lp90);
    let focus = sharpN;
    if (p.mainFaces) {
      const faceN = Math.min(1, Math.log1p(p.faceSharp) / ctx.lfp90);
      focus = 0.4 * sharpN + 0.6 * faceN; // หน้าคนชัดสำคัญกว่าฉากหลัง
      // โฟกัสหลุด: หน้าคนเบลอกว่าภาพอื่นในชุดชัดเจน และฉากหลังชัดกว่าหน้ามาก
      if (p.focusRatio < 0.05 && faceN < 0.5) { focus *= 0.6; add(2, 'โฟกัสไม่อยู่ที่ใบหน้า (ฉากหลังชัดกว่า)'); }
      else if (faceN > 0.8) goods.push('หน้าคมชัด');
    }
    // เกรน/noise ทำให้ภาพดู "มีรายละเอียด" มากกว่าความจริง จึงหักออกจากคะแนนความคม
    if (p.noise > 3) focus *= Math.max(0.3, 1 - (p.noise - 3) * 0.1);
    p.blurry = ctx.n >= 5 && p.focus < ctx.med * 0.3; // คมน้อยกว่า 30% ของภาพส่วนใหญ่ในชุด
    // ภาพสั่น: คมน้อยกว่าภาพส่วนใหญ่ในชุดมาก และรายละเอียดหายไปทิศเดียว (อาคาร/เส้นตรงที่คมปกติจะไม่ถูกนับ)
    if (p.motion > 0.5 && p.focus < ctx.med * 0.4) { focus *= 0.75; add(2, 'ภาพสั่นไหว (กล้องหรือคนขยับ)'); }

    // 2) แสง
    let exposure = clamp(1 - Math.abs(p.mean - 120) / 160 - p.clipHi * 2 - p.clipLo * 1.5, 0, 1);
    p.dark = p.mean < 50 || p.clipLo > 0.4;
    p.bright = p.mean > 210 || p.clipHi > 0.25;
    if (p.mainFaces && p.faceLum) {
      // ภาพที่มีคน ช่างภาพดูแสงที่หน้าคนเป็นหลัก (ภาพพื้นหลังขาว/มืดแบบตั้งใจจึงไม่ถูกหักคะแนน)
      const faceExp = clamp(1 - Math.max(0, Math.abs(p.faceLum - 140) - 40) / 80, 0, 1);
      exposure = 0.7 * faceExp + 0.3 * exposure;
      if (faceExp > 0.7) { p.dark = false; p.bright = false; }
      else if (p.faceLum < 90) add(1, 'หน้าคนมืดเกินไป');
      else if (p.faceLum > 200) add(1, 'หน้าคนสว่างจ้าเกินไป');
    }
    const light = clamp(0.75 * exposure + 0.15 * Math.min(1, p.std / 60) + 0.1 * Math.min(1, p.colorful / 70), 0, 1);

    // 3) องค์ประกอบภาพ
    let comp = 1;
    // เตือนเฉพาะเมื่อมีเส้นตรงชัด (อาคาร เวที ขอบฟ้า) เอียงไปทางเดียวกัน และแทบไม่มีเส้นที่ตรงแนวเลย
    if (p.tiltConf >= 0.3 && p.tiltVsLevel >= 3 && deg >= 1.5 && deg <= 12) {
      comp -= Math.min(0.35, deg * 0.05);
      add(deg >= 3 ? 2 : 1, `ภาพเอียงประมาณ ${deg.toFixed(1)}°`);
    }
    if (p.cutFaces) { comp -= 0.2 * Math.min(2, p.cutFaces); add(2, `หน้าคนถูกตัดที่ขอบภาพ ${p.cutFaces} คน`); }
    const s = p.mainFaces ? p.faceCenter : p.subj;
    if (s) {
      // วางตัวแบบตรงกลาง หรือตามเส้นแบ่ง 3 ส่วน ถือว่าดี ชิดขอบเกินไปหักคะแนน
      const pts = [[0.5, 0.5], [1 / 3, 1 / 3], [2 / 3, 1 / 3], [1 / 3, 2 / 3], [2 / 3, 2 / 3]];
      const d = Math.min(...pts.map(([x, y]) => Math.hypot(s.x - x, s.y - y)));
      if (d > 0.24) { comp -= 0.15; add(1, 'ตัวแบบอยู่ชิดขอบภาพ'); }
      else if (p.mainFaces) goods.push('จัดวางตัวแบบดี');
    }
    if (p.mainFaces && p.faceSize < 0.04 && p.mainFaces <= 2) { comp -= 0.1; add(1, 'ตัวแบบเล็กมากในภาพ'); }
    comp = clamp(comp, 0, 1);

    // 4) ใบหน้าและท่าทาง
    let face = null;
    if (p.faces) {
      const mf = p.mainFaces || p.faces;
      face = 1 - 0.6 * (p.closed / p.faces) - 0.15 * (p.blink || 0) - 0.35 * ((p.lookAway || 0) / mf) - 0.15 * ((p.talking || 0) / mf) + 0.1 * Math.min(1, (p.smile || 0) * 1.5);
      face = clamp(face, 0, 1);
      if (p.lookAway) add(p.lookAway === mf ? 2 : 1, `หันหน้าหนีกล้อง ${p.lookAway} คน`);
      if (p.talking) add(1, `อ้าปาก/กำลังพูด ${p.talking} คน`);
      if (!p.closed) goods.push(p.faces > 1 ? 'ทุกคนลืมตา' : 'ลืมตา');
      if ((p.smile || 0) > 0.45) goods.push('ยิ้ม');
    }

    // 5) สิ่งรบกวน
    let clean = 1;
    if (p.noise > 4) { clean -= Math.min(0.5, (p.noise - 4) * 0.08); add(p.noise > 7 ? 2 : 1, 'มีเกรน/noise สูง (ISO สูง)'); }
    // จุดจ้าเฉพาะที่ขอบ (เช่น หน้าต่าง ไฟ) ไม่นับภาพพื้นหลังขาวทั้งภาพ ที่ตั้งใจถ่ายแบบสตูดิโอ
    if (p.edgeGlare > 0.04 && p.edgeGlare < 0.3 && p.midGlare < 0.02 && p.edgeGlare > p.midGlare * 3) { clean -= 0.25; add(1, 'มีจุดสว่างจ้ารบกวนที่ขอบภาพ'); }
    clean = clamp(clean, 0, 1);

    const w = face === null
      ? { focus: 0.42, light: 0.25, comp: 0.2, face: 0, clean: 0.13 }
      : { focus: 0.32, light: 0.2, comp: 0.16, face: 0.22, clean: 0.1 };
    p.parts = { focus, light, comp, face, clean };
    p.score = Math.round(100 * (w.focus * focus + w.light * light + w.comp * comp + w.face * (face || 0) + w.clean * clean));
    issues.sort((a, b) => b.sev - a.sev);
    p.issues = issues;
    p.goods = goods;
    p.review = issues.some(i => i.sev >= 2) || p.closed > 0 || p.blurry;
  }

  // ---------- แสดงผล ----------
  function counts() {
    const P = state.photos;
    const kept = P.filter(p => p.keep).length;
    const dupGroups = state.groups.filter(g => g.length > 1);
    return {
      all: P.length, kept, drop: P.length - kept,
      dupGroups: dupGroups.length, dupPhotos: dupGroups.reduce((a, g) => a + g.length, 0),
      blurry: P.filter(p => p.blurry).length,
      review: P.filter(p => p.keep && p.review).length
    };
  }

  function renderStats() {
    const c = counts();
    $('stats').innerHTML = [
      ['ทั้งหมด', c.all, ''],
      ['กลุ่มภาพซ้ำ', c.dupGroups, `${num(c.dupPhotos)} รูป`],
      ['เก็บไว้', c.kept, 'keep'],
      ['คัดออก', c.drop, 'drop'],
      ['ภาพเบลอ', c.blurry, '']
    ].map(([label, n, extra]) => `<div class="stat ${extra === 'keep' || extra === 'drop' ? extra : ''}">
        <span>${label}</span><strong>${num(n)}</strong>${extra && extra !== 'keep' && extra !== 'drop' ? `<small>${extra}</small>` : ''}</div>`).join('');

    const tabs = [['all', 'ทั้งหมด', c.all], ['dup', 'เฉพาะกลุ่มภาพซ้ำ', c.dupPhotos], ['keep', 'เก็บไว้', c.kept], ['review', 'ควรตรวจซ้ำ', c.review], ['drop', 'คัดออก', c.drop]];
    $('tabs').innerHTML = tabs.map(([f, label, n]) =>
      `<button type="button" role="tab" class="chip${state.filter === f ? ' on' : ''}" data-f="${f}" aria-selected="${state.filter === f}">${label} (${num(n)})</button>`).join('');

    $('exportCount').textContent = `เก็บไว้ ${num(c.kept)} จาก ${num(c.all)} รูป`;
    $('exportBtn').disabled = !c.kept || state.exporting;
  }

  function renderSkipNote() {
    const s = state.skipped || {};
    const parts = [];
    if (s.raw) parts.push(`ไฟล์ RAW ${num(s.raw)} ไฟล์ (คัดลอกตามคู่ JPG ได้ตอนบันทึก)`);
    if (s.video) parts.push(`วิดีโอ ${num(s.video)} ไฟล์`);
    if (s.heic) parts.push(`HEIC ที่แปลงไม่ได้ ${num(s.heic)} ไฟล์`);
    if (s.other) parts.push(`ไฟล์อื่น ${num(s.other)} ไฟล์`);
    if (state.failed) parts.push(`รูปที่เปิดไม่ได้ ${num(state.failed)} ไฟล์`);
    const notAnalyzed = state.total - state.photos.length - state.failed;
    if (notAnalyzed > 0) parts.push(`ยังไม่ได้วิเคราะห์ ${num(notAnalyzed)} รูป (กดหยุดไว้)`);
    let note = parts.length ? 'ไม่ได้นำมาคัด: ' + parts.join(', ') : '';
    const unchecked = state.photos.filter(p => p.faces === undefined).length;
    if (!state.facesOff && unchecked) note += (note ? ' · ' : '') + `ยังไม่ได้ตรวจใบหน้า ${num(unchecked)} รูป (กดหยุดไว้)`;
    else if (state.facesOff) note += (note ? ' · ' : '') + 'ไม่ได้ตรวจใบหน้าและคนหลับตาในรอบนี้';
    $('skipNote').textContent = note;
    $('rawWrap').hidden = !s.raw;
  }

  // ---------- นาฬิกากล้องหลายตัว ----------
  // แต่ละกล้องมีค่าชดเชยเวลา (ms) เก็บใน settings.clock[ชื่อกล้อง] จำไว้ใช้ครั้งต่อไปด้วย เพราะนาฬิกากล้องตัวเดิมมักคลาดเท่าเดิม
  const camLabel = c => c || 'ไม่ทราบกล้อง (ไม่มีข้อมูลในไฟล์)';
  function fmtOff(ms) {
    if (!ms) return 'ตรงตามไฟล์';
    let a = Math.round(Math.abs(ms) / 1000);
    const d = Math.floor(a / 86400); a %= 86400;
    const h = Math.floor(a / 3600); a %= 3600;
    const m = Math.floor(a / 60), sec = a % 60;
    const parts = [];
    if (d) parts.push(`${num(d)} วัน`);
    if (h) parts.push(`${h} ชม.`);
    if (m) parts.push(`${m} นาที`);
    if (sec) parts.push(`${sec} วิ.`);
    return (ms > 0 ? '+' : '−') + parts.join(' ');
  }
  function cameras() {
    const m = new Map();
    for (const p of state.photos) {
      let c = m.get(p.cam);
      if (!c) m.set(p.cam, c = { cam: p.cam, n: 0, min: Infinity, max: -Infinity, photos: [] });
      c.n++; c.photos.push(p);
      if (p.shot < c.min) c.min = p.shot;
      if (p.shot > c.max) c.max = p.shot;
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.cam.localeCompare(b.cam)); // กล้องหลัก = รูปมากที่สุด
  }
  let clockCams = [];
  const offOf = cam => (state.settings.clock || {})[cam] || 0;
  function setOff(cam, ms) {
    const c = Object.assign({}, state.settings.clock);
    if (ms) c[cam] = ms; else delete c[cam];
    state.settings.clock = c;
    saveSettings();
    recompute();
    renderAll();
  }
  const CLOCK_STEPS = [['−1 ชม.', -3600e3], ['−10 นาที', -600e3], ['−1 นาที', -60e3], ['+1 นาที', 60e3], ['+10 นาที', 600e3], ['+1 ชม.', 3600e3]];
  function renderClock() {
    clockCams = cameras();
    const panel = $('clockPanel');
    panel.hidden = clockCams.length < 2;
    if (panel.hidden) return;
    const lo = Math.min(...clockCams.map(c => c.min + offOf(c.cam)));
    const hi = Math.max(...clockCams.map(c => c.max + offOf(c.cam)));
    const span = Math.max(1, hi - lo);
    const t = x => new Date(x).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    $('clockRows').innerHTML = clockCams.map((c, i) => {
      const off = offOf(c.cam), a = c.min + off, b = c.max + off;
      const left = (a - lo) / span * 100, width = (b - a) / span * 100;
      return `<div class="clock-row${i ? '' : ' ref'}" data-i="${i}">
        <div class="clock-name">${esc(camLabel(c.cam))}<small>${num(c.n)} รูป${i ? '' : ' · กล้องหลัก'} · ${fmtTime(a)} – ${t(b)}</small></div>
        <div class="clock-bar" title="ช่วงเวลาที่ถ่าย (หลังชดเชย)"><i style="left:${left}%;width:${width}%"></i></div>
        <div class="clock-ctl" role="group" aria-label="ชดเชยเวลา ${esc(camLabel(c.cam))}">
          ${CLOCK_STEPS.slice(0, 3).map(([l, d]) => `<button type="button" data-d="${d}">${l}</button>`).join('')}
          <output aria-live="polite">${fmtOff(off)}</output>
          ${CLOCK_STEPS.slice(3).map(([l, d]) => `<button type="button" data-d="${d}">${l}</button>`).join('')}
          ${i ? '<button type="button" data-a="start" title="เลื่อนให้รูปแรกของกล้องนี้ตรงกับรูปแรกของกล้องหลัก">เริ่มพร้อมกล้องหลัก</button>' : ''}
          ${off ? '<button type="button" data-a="zero">ล้าง</button>' : ''}
        </div>
      </div>`;
    }).join('');
  }
  $('clockRows').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const c = clockCams[+b.closest('.clock-row').dataset.i];
    if (!c) return;
    const ref = clockCams[0];
    // ตารางถูกสร้างใหม่หลังปรับ จึงคืนโฟกัสให้ปุ่มเดิม (ใช้คีย์บอร์ดกดซ้ำได้ต่อเนื่อง)
    const row = b.closest('.clock-row').dataset.i, sel = b.dataset.d ? `[data-d="${b.dataset.d}"]` : '';
    const refocus = () => { const x = $('clockRows').querySelector(`.clock-row[data-i="${row}"] button${sel}`); if (x) x.focus(); };
    setTimeout(refocus);
    if (b.dataset.d) setOff(c.cam, offOf(c.cam) + +b.dataset.d);
    else if (b.dataset.a === 'zero') setOff(c.cam, 0);
    else if (b.dataset.a === 'start') setOff(c.cam, Math.round((ref.min + offOf(ref.cam) - c.min) / 1000) * 1000);
  });
  $('clockReset').onclick = () => { state.settings.clock = {}; saveSettings(); recompute(); renderAll(); toast('ใช้เวลาตามไฟล์ของทุกกล้องแล้ว'); };

  // หาค่าชดเชยอัตโนมัติ: หาคู่ภาพที่หน้าตาเหมือนกันมาก (ฉากเดียวกัน) ระหว่างกล้องหลักกับกล้องอื่น
  // แล้วดูว่าเวลาต่างกันเท่าไร ถ้าหลายคู่ต่างกันเท่า ๆ กัน (ภายใน 2 นาที) ถือว่านาฬิกาคลาดเท่านั้น
  function packHash(h) { let a = 0, b = 0; for (let i = 0; i < 32; i++) { a = (a << 1) | h[i]; b = (b << 1) | h[i + 32]; } return [a >>> 0, b >>> 0]; }
  const pop = x => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24; };
  function estimateOffset(ref, other) {
    const R = ref.photos.map(p => ({ p, h: packHash(p.hash) })), O = other.photos.map(p => ({ p, h: packHash(p.hash) }));
    const s = SENS[1]; // เกณฑ์เข้ม: ต้องเหมือนกันมากจริง ๆ
    const dts = [];
    for (const o of O) {
      let best = null, bd = s.h + 1;
      for (const r of R) {
        const d = pop(o.h[0] ^ r.h[0]) + pop(o.h[1] ^ r.h[1]);
        if (d < bd && colorDist(o.p, r.p) <= s.c) { bd = d; best = r; }
      }
      if (best) dts.push(best.p.shot - o.p.shot);
    }
    if (dts.length < 3) return null;
    dts.sort((a, b) => a - b);
    const W = 120e3;
    let bi = 0, bn = 0;
    for (let i = 0, j = 0; i < dts.length; i++) {
      while (dts[i] - dts[j] > W) j++;
      if (i - j + 1 > bn) { bn = i - j + 1; bi = j; }
    }
    // ต้องได้อย่างน้อย 3 คู่ และเกินครึ่งของคู่ทั้งหมด จึงเชื่อได้
    if (bn < 3 || bn < dts.length / 2) return null;
    const win = dts.slice(bi, bi + bn);
    return { off: Math.round(win[Math.floor(bn / 2)] / 1000) * 1000, pairs: bn };
  }
  $('clockAuto').onclick = () => {
    const cams = cameras();
    if (cams.length < 2) return;
    const ref = cams[0], clock = Object.assign({}, state.settings.clock);
    const found = [], miss = [];
    for (const c of cams.slice(1)) {
      const r = estimateOffset(ref, c);
      if (!r) { miss.push(camLabel(c.cam)); continue; }
      const off = (clock[ref.cam] || 0) + r.off;
      if (off) clock[c.cam] = off; else delete clock[c.cam];
      found.push(`${camLabel(c.cam)} ${fmtOff(off)} (จาก ${num(r.pairs)} คู่ภาพ)`);
    }
    state.settings.clock = clock;
    saveSettings();
    recompute();
    renderAll();
    if (found.length) toast('ตั้งค่าชดเชยแล้ว: ' + found.join(', ') + (miss.length ? ` · หาไม่ได้: ${miss.join(', ')} ลองปรับเองด้วยปุ่ม` : ''));
    else toast('ไม่พบภาพฉากเดียวกันจากหลายกล้องพอจะเทียบเวลาได้ ลองกด "เริ่มพร้อมกล้องหลัก" หรือปรับเองด้วยปุ่ม', 'error');
  };

  function badgesOf(p) {
    const badges = [];
    if (p.best) badges.push('<b class="bd best">ดีที่สุดในกลุ่ม</b>');
    if (p.closed) badges.push(`<b class="bd warn">หลับตา ${p.closed} คน</b>`);
    if (p.blurry) badges.push('<b class="bd warn">เบลอ</b>');
    if (p.dark) badges.push('<b class="bd warn">มืด</b>');
    if (p.bright) badges.push('<b class="bd warn">สว่างเกิน</b>');
    // ปัญหาจากการประเมินแบบมืออาชีพ แสดงไม่เกิน 2 อันที่สำคัญที่สุด
    (p.issues || []).slice(0, 2).forEach(i => badges.push(`<b class="bd ${i.sev >= 2 ? 'warn' : 'minor'}" title="${esc(i.text)}">${esc(i.short)}</b>`));
    return badges;
  }

  // แถบคะแนน 5 ด้าน + ปัญหา + จุดเด่น (ใช้ในหน้าดูภาพใหญ่และหน้าเทียบภาพ)
  function detailHtml(p, compact) {
    const P = p.parts || {};
    const rows = [['โฟกัส/ความคม', P.focus], ['แสง', P.light], ['องค์ประกอบ', P.comp], ['ใบหน้า/ท่าทาง', P.face], ['สิ่งรบกวน', P.clean]]
      .filter(([, v]) => v !== null && v !== undefined);
    const bars = rows.map(([label, v]) => {
      const pct = Math.round(v * 100);
      const tone = pct >= 75 ? 'good' : pct >= 50 ? 'mid' : 'low';
      return `<span class="meter ${tone}" title="${label} ${pct}/100"><span>${label}</span><i><b style="width:${pct}%"></b></i><em>${pct}</em></span>`;
    }).join('');
    const iss = (p.issues || []).map(i => `<span class="chip-i ${i.sev >= 2 ? 'warn' : 'minor'}">${esc(compact ? i.short : i.text)}</span>`);
    if (p.closed) iss.unshift(`<span class="chip-i warn">หลับตา ${p.closed} คน</span>`);
    if (p.blurry) iss.unshift('<span class="chip-i warn">เบลอ</span>');
    const good = (p.goods || []).map(g => `<span class="chip-i good">${esc(g)}</span>`);
    return `<div class="meters">${bars}</div><div class="chips-i">${iss.join('')}${good.join('')}</div>`;
  }

  const statusText = keep => keep ? '✓ เก็บ' : '✕ คัดออก';
  function card(p) {
    const badges = badgesOf(p);
    const tip = `${p.name} · คะแนน ${p.score}` + (!p.keep && p.reason ? ` · ${p.reason}` : '');
    // กดด้วยคีย์บอร์ดได้: Tab/ลูกศรเลื่อน, Enter/Space สลับ เก็บ/คัดออก, Z ดูภาพใหญ่
    return `<div class="cp ${p.keep ? 'keep' : 'drop'}" data-id="${p.id}" title="${esc(tip)}" tabindex="-1" role="checkbox" aria-checked="${p.keep}" aria-label="${esc(p.name)} คะแนน ${p.score}" aria-keyshortcuts="Enter Space Z">
      <img src="${p.thumbUrl}" alt="" loading="lazy" draggable="false">
      <span class="cp-score" title="คะแนนความคมชัดและแสง">${p.score}</span>
      <button type="button" class="cp-zoom" tabindex="-1" aria-label="ดูภาพใหญ่ (Z)"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-4.5-4.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
      <span class="cp-status" aria-hidden="true">${statusText(p.keep)}</span>
      <span class="cp-badges">${badges.join('')}</span>
    </div>`;
  }

  // รูปจำนวนมาก: สร้างการ์ดเฉพาะส่วนที่ใกล้จะเห็นบนจอ ส่วนอื่นเป็นกล่องว่างที่จองความสูงไว้
  // (ไม่สร้าง DOM หลายพันชิ้นทุกครั้งที่เปลี่ยนแท็บหรือปรับค่า)
  const CHUNK = 48;            // การ์ดต่อหนึ่งก้อน
  const lazy = { chunks: [], io: null, focusId: null };
  function fillChunk(el) {
    const ids = lazy.chunks[+el.dataset.c];
    if (!ids || !el.classList.contains('lazy')) return;
    el.innerHTML = ids.map(id => card(state.byId.get(id))).join('');
    el.classList.remove('lazy');
    el.style.minHeight = '';
    lazy.io && lazy.io.unobserve(el);
  }
  function chunkHeight(n, width) {
    const cols = Math.max(1, Math.floor((width + 10) / 160));
    const cw = (width - (cols - 1) * 10) / cols;
    return Math.ceil(n / cols) * (cw * 2 / 3 + 6 + 10) - 10;
  }

  function renderList() {
    const f = state.filter;
    const view = [];
    lazy.chunks = [];
    if (lazy.io) lazy.io.disconnect();
    const width = $('list').clientWidth || 800;
    const grid = arr => {
      let out = '';
      for (let i = 0; i < arr.length; i += CHUNK) {
        const ids = arr.slice(i, i + CHUNK).map(p => p.id);
        ids.forEach(id => view.push(id));
        const c = lazy.chunks.push(ids) - 1;
        out += `<div class="cp-grid lazy" data-c="${c}" style="min-height:${chunkHeight(ids.length, width)}px"></div>`;
      }
      return out;
    };
    let html = '';

    if (f === 'keep' || f === 'drop' || f === 'review') {
      const arr = [...state.photos].sort(byTime).filter(p => (f === 'keep' ? p.keep : f === 'drop' ? !p.keep : p.keep && p.review));
      if (arr.length) html = (f === 'review' ? '<p class="muted small review-note">ภาพที่ระบบเก็บไว้ แต่พบปัญหาสำคัญ เช่น โฟกัสหลุด ภาพสั่น หลับตา หน้าถูกตัด ลองเปิดดูภาพใหญ่ก่อนตัดสินใจ</p>' : '') + grid(arr);
    } else {
      let singles = [];
      let dupNo = 0;
      const flush = () => {
        if (!singles.length) return;
        html += `<section class="grp single"><header><strong>ภาพเดี่ยว</strong><span class="muted">${num(singles.length)} รูป · ไม่มีภาพที่คล้ายกัน</span></header>${grid(singles)}</section>`;
        singles = [];
      };
      state.groups.forEach((g, gi) => {
        if (g.length === 1) { if (f === 'all') singles.push(g[0]); return; }
        flush();
        dupNo++;
        const k = g.filter(p => p.keep).length;
        html += `<section class="grp" data-g="${gi}"><header><strong>กลุ่มภาพซ้ำ ${dupNo}</strong>
          <span class="muted">${g.length} รูป · ${fmtTime(g[0].time)} · เก็บไว้ <b class="gk">${k}</b> รูป</span>
          <button type="button" class="btn btn-ghost btn-sm grp-cmp" data-g="${gi}">เทียบภาพในกลุ่ม</button></header>${grid(g)}</section>`;
      });
      flush();
    }
    state.view = view;
    $('list').innerHTML = html || '<div class="empty"><h2>ไม่มีรูปในหมวดนี้</h2></div>';

    const boxes = $('list').querySelectorAll('.cp-grid.lazy');
    if ('IntersectionObserver' in window) {
      lazy.io = new IntersectionObserver(es => es.forEach(e => e.isIntersecting && fillChunk(e.target)), { rootMargin: '1200px 0px' });
      boxes.forEach(b => lazy.io.observe(b));
    } else boxes.forEach(fillChunk);
    // การ์ดแรกเป็นจุดที่กด Tab เข้ามา (roving tabindex: ทั้งรายการนับเป็นจุดเดียว)
    const first = view.includes(lazy.focusId) ? lazy.focusId : view[0];
    if (first !== undefined) cardEl(first, false);
  }

  // หาการ์ดของรูป (สร้างก้อนนั้นก่อนถ้ายังไม่ได้สร้าง) และตั้งให้เป็นจุดที่ Tab เข้ามา
  function cardEl(id, focus) {
    const c = lazy.chunks.findIndex(ids => ids.includes(id));
    if (c < 0) return null;
    const box = $('list').querySelector(`.cp-grid[data-c="${c}"]`);
    if (!box) return null;
    fillChunk(box);
    const el = box.querySelector(`.cp[data-id="${id}"]`);
    if (!el) return null;
    $('list').querySelectorAll('.cp[tabindex="0"]').forEach(x => { if (x !== el) x.tabIndex = -1; });
    el.tabIndex = 0;
    lazy.focusId = id;
    if (focus) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); }
    return el;
  }

  function renderAll() {
    $('setKeep').value = String(state.settings.keep);
    $('setSens').value = String(state.settings.sens);
    $('sensLabel').textContent = SENS[state.settings.sens].label;
    $('setBlur').checked = !!state.settings.dropBlur;
    renderSkipNote();
    renderClock();
    renderStats();
    renderList();
    renderWmControls();
    drawWmPreview();
  }

  // ---------- ปรับภาพและลายน้ำ ----------
  const wmPv = { id: null, bmp: null, busy: null, holding: false };
  function exportLabel() {
    const w = state.settings.wm.on, e = state.settings.enh.on;
    const where = window.showDirectoryPicker ? 'ลงโฟลเดอร์' : ''; // มือถือเลือกโฟลเดอร์ไม่ได้
    if (w && e) return 'ปรับภาพ ใส่ลายน้ำ และบันทึก';
    if (w) return 'ใส่ลายน้ำและบันทึก' + where;
    if (e) return 'ปรับภาพและบันทึก' + where;
    return 'บันทึกรูปที่เก็บไว้' + where;
  }
  function renderWmControls() {
    const w = state.settings.wm, en = state.settings.enh;
    $('wmOn').checked = w.on;
    $('wmFields').classList.toggle('off', !w.on);
    $('enhOn').checked = en.on;
    $('enhFields').classList.toggle('off', !en.on);
    $('holdCompare').hidden = !en.on && !w.on;
    const nKept = state.photos.filter(p => p.keep).length;
    $('wmPrev').hidden = $('wmNext').hidden = nKept < 2;
    [['wmStyle', w.style], ['wmPos', w.pos], ['wmSize', w.size], ['enhLevel', en.level], ['enhLook', en.look]].forEach(([id, v]) => {
      $(id).querySelectorAll('button').forEach(b => {
        b.classList.toggle('on', b.dataset.v === v);
        b.setAttribute('aria-checked', b.dataset.v === v);
      });
    });
    $('wmPosWrap').hidden = w.style === 'center';
    $('wmOpacity').value = String(w.opacity);
    $('wmOpLabel').textContent = w.opacity + '%';
    if (!state.exporting) $('exportBtn').textContent = exportLabel(); // ระหว่างบันทึก ปุ่มแสดงความคืบหน้าอยู่
  }

  // รูปตัวอย่าง: รูปที่เก็บไว้ (ถ้าไม่มี ใช้ภาพทิวทัศน์สมมติ)
  async function drawWmPreview() {
    const canvas = $('wmCanvas');
    const kept = state.photos.filter(p => p.keep).sort(byTime);
    let p = state.byId.get(wmPv.id);
    if (!p || !p.keep) p = kept[0];
    // กดค้างปุ่มเทียบ = แสดงภาพต้นฉบับ ไม่ปรับ ไม่มีลายน้ำ
    const opts = wmPv.holding ? null : wmOpts();
    const enh = wmPv.holding ? null : enhOpts();
    $('pvTag').hidden = !wmPv.holding;
    const showInfo = info => {
      $('enhInfo').textContent = wmPv.holding ? '' : !enh ? '' : info && info.length
        ? 'ปรับภาพนี้: ' + info.join(' · ') : 'ภาพนี้สมดุลดีอยู่แล้ว ปรับเพียงเล็กน้อย';
    };
    if (!p) {
      wmPv.id = null;
      $('wmPreviewName').textContent = 'ยังไม่มีรูปที่เก็บไว้ แสดงภาพตัวอย่าง';
      return WM.renderPreview(canvas, sampleScene, opts, null).then(() => showInfo(null));
    }
    if (wmPv.id !== p.id || !wmPv.bmp) {
      wmPv.id = p.id;
      const id = p.id;
      const job = WM.decode(p.file).then(bmp => {
        // ย่อไว้เพื่อให้ปรับค่าแล้ววาดใหม่ได้เร็ว
        const sc = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        bmp.close();
        return c;
      });
      wmPv.busy = job;
      let src;
      try { src = await job; } catch (e) { return; }
      if (wmPv.id !== id) return; // ผู้ใช้เปลี่ยนภาพไปแล้ว
      wmPv.bmp = src;
    }
    $('wmPreviewName').textContent = `${p.name} · ${kept.indexOf(p) + 1}/${kept.length} รูปที่เก็บไว้`;
    showInfo(await WM.renderPreview(canvas, wmPv.bmp, opts, enh));
  }
  const onWm = () => { saveSettings(); renderWmControls(); drawWmPreview(); drawSample(); };
  $('wmOn').onchange = () => { state.settings.wm.on = $('wmOn').checked; onWm(); };
  $('enhOn').onchange = () => { state.settings.enh.on = $('enhOn').checked; onWm(); };
  [['wmStyle', 'wm', 'style'], ['wmPos', 'wm', 'pos'], ['wmSize', 'wm', 'size'], ['enhLevel', 'enh', 'level'], ['enhLook', 'enh', 'look']].forEach(([id, group, key]) => {
    $(id).addEventListener('click', e => {
      const b = e.target.closest('button[data-v]');
      if (!b) return;
      state.settings[group][key] = b.dataset.v;
      onWm();
    });
  });
  // กดค้างเพื่อเทียบกับภาพก่อนปรับ
  const hold = on => { if (wmPv.holding === on) return; wmPv.holding = on; drawWmPreview(); };
  const hc = $('holdCompare');
  hc.addEventListener('pointerdown', e => { e.preventDefault(); hc.setPointerCapture(e.pointerId); hold(true); });
  ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(ev => hc.addEventListener(ev, () => hold(false)));
  hc.addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); hold(true); } });
  hc.addEventListener('keyup', () => hold(false));
  hc.addEventListener('blur', () => hold(false));
  $('wmOpacity').oninput = () => { state.settings.wm.opacity = +$('wmOpacity').value; onWm(); };
  // ลูกศรซ้าย/ขวาบนภาพตัวอย่าง: เลื่อนดูรูปที่เก็บไว้
  const wmStep = d => {
    const kept = state.photos.filter(p => p.keep).sort(byTime);
    if (kept.length < 2) return toast('มีรูปที่เก็บไว้เพียงรูปเดียว');
    const i = Math.max(0, kept.findIndex(p => p.id === wmPv.id));
    wmPv.id = kept[(i + d + kept.length) % kept.length].id;
    wmPv.bmp = null;
    drawWmPreview();
  };
  $('wmPrev').onclick = () => wmStep(-1);
  $('wmNext').onclick = () => wmStep(1);

  // ---------- โต้ตอบ ----------
  function setKeep(p, keep) {
    p.keep = keep;
    if (keep === p.auto) state.overrides.delete(p.id); else state.overrides.set(p.id, keep);
    if (p.key) PCSKStore.setPick(p.key, state.overrides.has(p.id) ? keep : null); // จำไว้เผื่อแท็บถูกปิด
    document.querySelectorAll(`.cp[data-id="${p.id}"]`).forEach(el => {
      el.className = 'cp ' + (keep ? 'keep' : 'drop');
      el.setAttribute('aria-checked', keep);
      el.querySelector('.cp-status').textContent = statusText(keep);
    });
    const gk = document.querySelector(`.grp[data-g="${p.group}"] .gk`);
    if (gk) gk.textContent = state.groups[p.group].filter(x => x.keep).length;
    renderStats();
    renderWmControls();
    drawWmPreview();
  }

  $('list').addEventListener('click', e => {
    const cb = e.target.closest('.grp-cmp');
    if (cb) return openCompare(+cb.dataset.g);
    const el = e.target.closest('.cp');
    if (!el) return;
    const p = state.byId.get(+el.dataset.id);
    cardEl(p.id, false);
    if (e.target.closest('.cp-zoom')) openPreview(p.id);
    else setKeep(p, !p.keep);
  });
  // คีย์บอร์ดบนการ์ด: ลูกศรเลื่อน, Home/End, Enter/Space สลับ, Z หรือ O ดูภาพใหญ่
  $('list').addEventListener('keydown', e => {
    const el = e.target.closest && e.target.closest('.cp');
    if (!el || e.target !== el || e.altKey || e.ctrlKey || e.metaKey) return;
    const id = +el.dataset.id, p = state.byId.get(id);
    const k = e.key;
    if (k === 'Enter' || k === ' ') { e.preventDefault(); setKeep(p, !p.keep); return; }
    if (k === 'z' || k === 'Z' || k === 'o' || k === 'O') { e.preventDefault(); openPreview(id); return; }
    const i = state.view.indexOf(id);
    let j = null;
    if (k === 'ArrowRight') j = i + 1;
    else if (k === 'ArrowLeft') j = i - 1;
    else if (k === 'Home') j = 0;
    else if (k === 'End') j = state.view.length - 1;
    else if (k === 'ArrowDown' || k === 'ArrowUp') {
      const cols = getComputedStyle(el.parentElement).gridTemplateColumns.split(' ').length || 1;
      j = i + (k === 'ArrowDown' ? cols : -cols);
    }
    if (j === null) return;
    e.preventDefault();
    j = Math.max(0, Math.min(state.view.length - 1, j));
    if (j !== i) cardEl(state.view[j], true);
  });
  $('tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-f]');
    if (!b) return;
    state.filter = b.dataset.f;
    renderStats();
    renderList();
  });

  const onSetting = () => {
    state.settings.keep = +$('setKeep').value;
    state.settings.sens = +$('setSens').value;
    state.settings.dropBlur = $('setBlur').checked;
    saveSettings();
    recompute();
    renderAll();
  };
  $('setKeep').onchange = onSetting;
  $('setSens').oninput = onSetting;
  $('setBlur').onchange = onSetting;
  $('resetManual').onclick = () => { PCSKStore.clearPicks(state.photos.map(p => p.key).filter(Boolean)); state.overrides.clear(); recompute(); renderAll(); toast('กลับไปใช้ผลที่ระบบเลือกแล้ว'); };
  $('restart').onclick = () => {
    if (state.overrides.size && !confirm('ยกเลิกผลการคัดนี้และเริ่มใหม่?')) return;
    resetResults();
    show('stepStart');
  };

  // ---------- ดูภาพใหญ่ ----------
  const pv = { el: $('preview'), img: $('pvImg'), idx: 0, url: null };
  function openPreview(id) {
    pv.idx = Math.max(0, state.view.indexOf(id));
    pv.el.hidden = false;
    document.body.classList.add('no-scroll');
    showPreview();
  }
  function showPreview() {
    const p = state.byId.get(state.view[pv.idx]);
    if (!p) return closePreview();
    if (pv.url) URL.revokeObjectURL(pv.url);
    pv.url = URL.createObjectURL(p.file);
    pv.img.src = p.thumbUrl;
    const full = new Image();
    const url = pv.url;
    full.onload = () => { if (pv.url === url) pv.img.src = url; };
    full.src = url;
    const notes = [];
    if (p.best) notes.push('ดีที่สุดในกลุ่ม');
    if (p.faces) notes.push(p.closed ? `${p.faces} หน้า หลับตา ${p.closed} คน` : `${p.faces} หน้า ลืมตาครบ`);
    if (!p.keep && p.reason) notes.push(p.reason);
    $('pvInfo').textContent = `${pv.idx + 1}/${state.view.length} · ${p.name} · ${fmtTime(p.time)} · คะแนน ${p.score}` + (notes.length ? ' · ' + notes.join(', ') : '');
    $('pvDetail').innerHTML = detailHtml(p, false);
    const t = $('pvToggle');
    t.textContent = p.keep ? '✓ เก็บไว้ (กดเพื่อคัดออก)' : '✕ คัดออก (กดเพื่อเก็บ)';
    t.className = 'btn btn-sm ' + (p.keep ? 'btn-keep' : 'btn-light');
  }
  function closePreview() {
    const id = state.view[pv.idx];
    pv.el.hidden = true;
    if (id !== undefined) cardEl(id, true); // กลับไปที่การ์ดของรูปล่าสุด (สะดวกสำหรับคีย์บอร์ด)
    pv.img.removeAttribute('src');
    if (pv.url) { URL.revokeObjectURL(pv.url); pv.url = null; }
    document.body.classList.remove('no-scroll');
  }
  const pvStep = d => { pv.idx = (pv.idx + d + state.view.length) % state.view.length; showPreview(); };
  const pvToggle = () => { const p = state.byId.get(state.view[pv.idx]); setKeep(p, !p.keep); showPreview(); };
  $('pvPrev').onclick = () => pvStep(-1);
  $('pvNext').onclick = () => pvStep(1);
  $('pvClose').onclick = closePreview;
  $('pvToggle').onclick = pvToggle;
  pv.el.addEventListener('click', e => { if (e.target.classList.contains('lb-stage')) closePreview(); });
  // มือถือ: ปัดซ้าย/ขวาเพื่อเปลี่ยนภาพ แตะสองครั้งเพื่อสลับ เก็บ / คัดออก
  const sw = { x: 0, y: 0, t: 0, lastTap: 0 };
  pv.el.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) { sw.t = 0; return; }
    sw.x = e.touches[0].clientX; sw.y = e.touches[0].clientY; sw.t = Date.now();
  }, { passive: true });
  pv.el.addEventListener('touchend', e => {
    if (!sw.t || e.target.closest('button')) return;
    const t = e.changedTouches[0], dx = t.clientX - sw.x, dy = t.clientY - sw.y, dt = Date.now() - sw.t;
    sw.t = 0;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5 && dt < 700) { pvStep(dx < 0 ? 1 : -1); return; }
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && e.target === pv.img) { // แตะพื้นหลังหนึ่งครั้ง = ปิด จึงนับเฉพาะการแตะที่ตัวภาพ
      const now = Date.now();
      if (now - sw.lastTap < 300) { e.preventDefault(); sw.lastTap = 0; pvToggle(); }
      else sw.lastTap = now;
    }
  });
  document.addEventListener('keydown', e => {
    if (pv.el.hidden) return;
    if (e.key === 'Escape') closePreview();
    else if (e.key === 'ArrowLeft') pvStep(-1);
    else if (e.key === 'ArrowRight') pvStep(1);
    else if (e.key === ' ' || e.key.toLowerCase() === 'k') { e.preventDefault(); pvToggle(); }
  });

  // ---------- เทียบภาพในกลุ่มแบบข้างกัน ----------
  const cmp = { gi: null, urls: [] };
  function openCompare(gi) {
    const g = [...state.groups[gi]].sort(byTime);
    cmp.gi = gi;
    cmp.urls = g.map(p => URL.createObjectURL(p.file));
    const n = g.length, cols = n <= 2 ? n : n <= 4 ? 2 : 3;
    const grid = $('cmpGrid');
    grid.style.setProperty('--cols', cols);
    grid.style.setProperty('--rows', Math.min(Math.ceil(n / cols), 2));
    grid.innerHTML = g.map((p, i) => `<figure class="cmp-cell" data-id="${p.id}">
        <div class="cmp-img" title="คลิกเพื่อสลับ เก็บ / คัดออก"><img src="${cmp.urls[i]}" alt="${esc(p.name)}"></div>
        <figcaption></figcaption></figure>`).join('');
    renderCompare();
    $('compare').hidden = false;
    document.body.classList.add('no-scroll');
  }
  function renderCompare() {
    const g = state.groups[cmp.gi];
    if (!g) return closeCompare();
    const k = g.filter(p => p.keep).length;
    $('cmpTitle').textContent = `เทียบภาพในกลุ่ม · ${g.length} รูป · เก็บไว้ ${k} รูป · คลิกที่ภาพเพื่อสลับ เก็บ / คัดออก`;
    $('cmpGrid').querySelectorAll('.cmp-cell').forEach(el => {
      const p = state.byId.get(+el.dataset.id);
      el.className = 'cmp-cell ' + (p.keep ? 'keep' : 'drop');
      el.querySelector('figcaption').innerHTML = `
        <span class="cmp-name">${esc(p.name)} · คะแนน ${p.score}</span>
        <div class="cmp-detail">${detailHtml(p, true)}</div>
        <span class="cmp-btns">
          <button type="button" class="btn btn-sm ${p.keep ? 'btn-keep' : 'btn-light'}" data-act="toggle">${p.keep ? '✓ เก็บ' : '✕ คัดออก'}</button>
          <button type="button" class="btn btn-sm btn-ghost cmp-only" data-act="only">เก็บภาพนี้ภาพเดียว</button>
        </span>`;
    });
  }
  function closeCompare() {
    $('compare').hidden = true;
    $('cmpGrid').innerHTML = '';
    cmp.urls.forEach(u => URL.revokeObjectURL(u));
    cmp.urls = [];
    cmp.gi = null;
    document.body.classList.remove('no-scroll');
  }
  $('cmpGrid').addEventListener('click', e => {
    const cell = e.target.closest('.cmp-cell');
    if (!cell) return;
    const p = state.byId.get(+cell.dataset.id);
    const act = e.target.closest('[data-act]');
    if (act && act.dataset.act === 'only') state.groups[cmp.gi].forEach(q => { if (q.keep !== (q.id === p.id)) setKeep(q, q.id === p.id); });
    else if (act || e.target.closest('.cmp-img')) setKeep(p, !p.keep);
    else return;
    renderCompare();
  });
  $('cmpClose').onclick = closeCompare;
  document.addEventListener('keydown', e => { if (!$('compare').hidden && e.key === 'Escape') closeCompare(); });

  // ---------- บันทึกรูปที่เก็บไว้ ----------
  function exportItems() {
    const withRaw = $('withRaw').checked && !$('rawWrap').hidden;
    const items = [];
    for (const p of state.photos.filter(x => x.keep).sort(byTime)) {
      const raw = withRaw ? state.raws.get(stemKey(p.path)) : null;
      items.push({ file: p.file, raw });
    }
    return items;
  }
  const splitName = n => { const d = n.lastIndexOf('.'); return d > 0 ? [n.slice(0, d), n.slice(d)] : [n, '']; };

  async function exists(dir, name) {
    try { await dir.getFileHandle(name); return true; } catch (e) { return false; }
  }
  // ตั้งชื่อไม่ให้ซ้ำ และไม่เขียนทับไฟล์ที่มีอยู่แล้วในโฟลเดอร์ปลายทาง
  async function uniqueStem(dir, stem, exts, used) {
    let n = 1, cand = stem;
    const taken = async c => {
      for (const ext of exts) {
        const name = (c + ext).toLowerCase();
        if (used.has(name)) return true;
        if (dir && await exists(dir, c + ext)) return true;
      }
      return false;
    };
    while (await taken(cand)) { n++; cand = `${stem} (${n})`; }
    exts.forEach(ext => used.add((cand + ext).toLowerCase()));
    return cand;
  }

  // สร้างไฟล์ที่จะบันทึกทีละไฟล์ตามลำดับ (ปรับภาพ + ลายน้ำ แล้วตามด้วย RAW คู่กัน ถ้ามี)
  // ทำทีละรูปเมื่อถูกเรียก ไม่สร้างล่วงหน้าทั้งหมด หน่วยความจำจึงไม่เต็มเมื่อบันทึกรูปจำนวนมากบนมือถือ
  // ใช้ค่าตั้งค่า ณ ตอนเริ่ม ทุกรูปในชุดจึงได้ลายน้ำแบบเดียวกันแม้มีการปรับค่าระหว่างบันทึก
  function makeProducer(items, dir) {
    const used = new Set(), queue = [];
    const wm = wmOpts() ? Object.assign({}, wmOpts()) : null, enh = enhOpts();
    const asIs = []; // รูปที่ปรับ/ใส่ลายน้ำไม่ได้ จึงคัดลอกต้นฉบับไปแทน
    const total = items.reduce((a, it) => a + (it.raw ? 2 : 1), 0);
    let idx = 0;
    async function next() {
      if (!queue.length) {
        if (idx >= items.length) return null;
        const it = items[idx++];
        let [stem, ext] = splitName(it.file.name);
        let data = it.file;
        if (wm || enh) {
          try {
            // ส่งรูปถัดไปด้วย ให้ Worker ปรับภาพล่วงหน้าระหว่างที่รูปนี้กำลังใส่ลายน้ำ
            const r = await WM.renderFile(it.file, wm, enh, idx < items.length ? items[idx].file : null);
            data = r.blob;
            ext = r.ext;
          } catch (e) {
            console.warn('ปรับภาพ/ใส่ลายน้ำไม่ได้ คัดลอกต้นฉบับแทน', it.file.name, e);
            asIs.push(it.file.name);
          }
        }
        const rawExt = it.raw ? splitName(it.raw.name)[1] : null;
        const finalStem = await uniqueStem(dir, stem, rawExt ? [ext, rawExt] : [ext], used);
        const type = data.type || (ext === '.png' ? 'image/png' : 'image/jpeg');
        queue.push(new File([data], finalStem + ext, { type }));
        if (it.raw) queue.push(new File([it.raw], finalStem + rawExt, { type: it.raw.type || 'application/octet-stream' }));
      }
      return queue.shift();
    }
    return { next, total, asIs };
  }

  async function writeAll(items, writeFile, onProgress) {
    const pr = makeProducer(items, writeFile.dir);
    let f, done = 0;
    while ((f = await pr.next())) {
      await writeFile(f.name, f);
      onProgress(++done, pr.total);
    }
    return { total: pr.total, asIs: pr.asIs };
  }
  const asIsNote = r => (r.asIs.length ? ` · ${num(r.asIs.length)} รูปปรับภาพไม่ได้ จึงบันทึกต้นฉบับแทน: ${r.asIs.slice(0, 3).join(', ')}${r.asIs.length > 3 ? ' ...' : ''}` : '');

  // ---------- บันทึกแบบไม่มีโฟลเดอร์ปลายทาง (มือถือ) ----------
  // วิธีบันทึกหลักแยกตามเครื่อง:
  // - iPhone/iPad: เมนูแชร์ > "บันทึกรูปภาพ" เป็นทางเดียวที่รูปเข้าแอปรูปภาพได้
  // - Android และคอมพิวเตอร์: ดาวน์โหลดทั้งหมด แตะครั้งเดียว รูปไปอยู่ในโฟลเดอร์ Download
  // ทุกวิธีสร้างไฟล์ทีละรูป/ทีละชุดระหว่างบันทึก ไม่เก็บไฟล์ของทุกรูปไว้ในหน่วยความจำพร้อมกัน
  const save = { items: [], total: 0, est: 0, gen: 0, work: null, sh: null };
  const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_ANDROID = /Android/i.test(navigator.userAgent);
  const ZIP_MAX = MOBILE ? 300e6 : 1.5e9; // .zip ต้องถือทุกไฟล์ไว้พร้อมกัน มือถือจึงจำกัดไว้ต่ำ
  const MANY = 100; // รูปเยอะกว่านี้ แนะนำให้ใช้คอมพิวเตอร์
  // ขนาดชุดสำหรับเมนูแชร์: Chrome บน Android รับได้ครั้งละไม่เกิน 10 ไฟล์ / 50 MB
  // iPhone ส่งชุดใหญ่เกินไปแล้วเมนูแชร์ค้างหรือบันทึกไม่ครบ จึงจำกัดไว้ที่ 20 รูป / 100 MB
  const BATCH_N = IS_IOS ? 20 : 10, BATCH_B = IS_IOS ? 100e6 : 45e6;
  // ลิงก์ดาวน์โหลด: iPhone ถามยืนยันทีละไฟล์ จึงต้องเก็บลิงก์ไว้นานพอให้กดครบ
  const URL_TTL = IS_IOS ? 10 * 60e3 : 60e3;

  function canShare(files) {
    if (!navigator.share || !navigator.canShare) return false;
    try { return navigator.canShare({ files }); } catch (e) { return false; }
  }
  const shareSupported = () => canShare([new File([new Uint8Array(4)], 'test.jpg', { type: 'image/jpeg' })]);
  const shareLabel = () => (IS_IOS ? 'บันทึกลงแอปรูปภาพ' : 'ส่งผ่านเมนูแชร์');

  function setWork(kind) {
    save.work = kind;
    keepAwake('save', !!kind || !!(save.sh && save.sh.pumping));
    $('saveEach').disabled = kind === 'zip' || kind === 'each';
    $('saveZip').disabled = !!kind;
  }

  // ----- เมนูแชร์: เตรียมไฟล์ทีละชุด แล้วให้ผู้ใช้แตะส่ง (เบราว์เซอร์ต้องการให้แตะทุกครั้งที่เปิดเมนูแชร์) -----
  function shareState() {
    const sh = save.sh;
    const b = $('saveShare');
    if (!sh) { b.disabled = false; b.textContent = shareLabel(); return; }
    const ready = sh.queue[0];
    if (ready && ready.length) {
      b.disabled = false;
      const only = sh.done && sh.queue.length === 1 && sh.batchNo === 1;
      b.textContent = only ? `${shareLabel()} (${num(ready.length)} ไฟล์)` : `${shareLabel()} ชุดที่ ${num(sh.batchNo)} (${num(ready.length)} ไฟล์)`;
    } else {
      b.disabled = true;
      b.textContent = `กำลังเตรียมชุดที่ ${num(sh.batchNo)}... ${num(sh.made)}/${num(save.total)}`;
    }
    $('saveProgress').textContent = sh.sent ? `ส่งแล้ว ${num(sh.sent)} จาก ${num(save.total)} ไฟล์` : '';
  }
  function startShare() {
    if (save.sh) return;
    save.sh = { pr: makeProducer(save.items, null), queue: [], carry: null, done: false, pumping: false, inflight: false,
      made: 0, sent: 0, batchNo: 1, skipped: [], gen: save.gen };
    pump();
  }
  // เตรียมชุดถัดไปไว้ล่วงหน้า 1 ชุด (2 ชุดระหว่างที่เมนูแชร์เปิดอยู่) เพื่อไม่ให้ผู้ใช้ต้องรอนาน
  async function pump() {
    const sh = save.sh;
    if (!sh || sh.pumping) return;
    sh.pumping = true;
    keepAwake('save', true);
    try {
      while (save.sh === sh && sh.gen === save.gen && !sh.done && sh.queue.length < (sh.inflight ? 2 : 1)) {
        const batch = [];
        let bytes = 0;
        while (batch.length < BATCH_N) {
          const f = sh.carry || await sh.pr.next();
          sh.carry = null;
          if (save.sh !== sh || sh.gen !== save.gen) return;
          if (!f) { sh.done = true; break; }
          if (!sh.carryCounted) sh.made++;
          sh.carryCounted = false;
          if (!canShare([f])) { sh.skipped.push(f.name); shareState(); continue; } // เช่น ไฟล์ RAW
          if (batch.length && bytes + f.size > BATCH_B) { sh.carry = f; sh.carryCounted = true; break; }
          batch.push(f);
          bytes += f.size;
          shareState();
        }
        if (batch.length) sh.queue.push(batch);
        shareState();
      }
    } catch (e) { saveFail(e); }
    finally {
      sh.pumping = false;
      keepAwake('save', !!save.work);
      if (save.sh === sh) { shareState(); finishShareIfDone(); }
    }
  }
  function finishShareIfDone() {
    const sh = save.sh;
    if (!sh || !sh.done || sh.queue.length || sh.inflight || sh.carry) return;
    const pr = sh.pr;
    closeSave();
    if (sh.skipped.length) toast(`ส่งออก ${num(sh.sent)} ไฟล์แล้ว · ${num(sh.skipped.length)} ไฟล์ส่งผ่านเมนูแชร์ไม่ได้ (เช่น ไฟล์ RAW) ใช้ "ดาวน์โหลดทั้งหมด" แทน`, 'error');
    else if (pr.asIs.length) toast(`ส่งออกครบ ${num(sh.sent)} ไฟล์แล้ว` + asIsNote(pr), 'error');
    else toast(`ส่งออกครบ ${num(sh.sent)} ไฟล์แล้ว`);
  }
  $('saveShare').onclick = async () => {
    if (!save.sh) { startShare(); shareState(); return; } // วิธีรอง: แตะครั้งแรกเริ่มเตรียมไฟล์
    const sh = save.sh, batch = sh.queue[0];
    if (!batch) return;
    // เรียกเมนูแชร์ทันทีในจังหวะที่แตะ (ถ้ารอทำอย่างอื่นก่อน เบราว์เซอร์จะไม่ยอมเปิด)
    let pending;
    try { pending = navigator.share({ files: batch }); }
    catch (e) { pending = Promise.reject(e); }
    sh.inflight = true;
    $('saveShare').disabled = true;
    // ปลดปุ่มเองหลังเมนูแชร์ปิด แม้ iPhone บางรุ่นจะไม่แจ้งผลกลับมา ปุ่มจึงไม่ล็อกค้าง
    setTimeout(() => { if (save.sh === sh) shareState(); }, 1500);
    pump(); // เตรียมชุดถัดไประหว่างที่เมนูแชร์เปิดอยู่
    try {
      await pending;
      if (save.sh !== sh) return;
      if (sh.queue[0] === batch) sh.queue.shift();
      if (!batch.sent) { batch.sent = true; sh.sent += batch.length; sh.batchNo++; } // กันนับซ้ำถ้าแตะส่งชุดเดิมสองครั้ง
    } catch (e) {
      if (save.sh !== sh) return;
      if (e.name === 'AbortError') { /* ผู้ใช้ปิดเมนูแชร์เอง ชุดนี้ยังรอส่งอยู่ */ }
      else if (e.name === 'InvalidStateError') toast('เมนูแชร์เดิมยังค้างอยู่ ถ้ากดไม่ได้ ให้รีเฟรชหน้าเว็บแล้วเลือกรูปชุดเดิม (ผลการคัดจำไว้แล้ว)', 'error');
      else { console.error(e); toast('เปิดเมนูแชร์ไม่สำเร็จ ลองใช้ "ดาวน์โหลดทั้งหมด" แทน', 'error'); }
    }
    sh.inflight = false;
    shareState();
    pump();
    finishShareIfDone();
  };

  // ----- ดาวน์โหลดทั้งหมด: สร้างทีละไฟล์ ดาวน์โหลด แล้วไปไฟล์ถัดไป -----
  function download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), URL_TTL);
  }
  const saveFail = e => { console.error(e); toast('บันทึกไม่สำเร็จ: ' + ((e && e.message) || e), 'error'); };

  $('saveEach').onclick = async () => {
    if (save.work) return;
    const gen = save.gen, pr = makeProducer(save.items, null);
    setWork('each');
    let n = 0;
    try {
      let f;
      while ((f = await pr.next())) {
        if (gen !== save.gen) return; // ปิดหน้าต่างบันทึกระหว่างทาง = หยุด
        download(f, f.name);
        n++;
        $('saveEach').textContent = `กำลังดาวน์โหลด ${num(n)}/${num(pr.total)}`;
        await new Promise(r => setTimeout(r, IS_IOS ? 800 : 350)); // เว้นจังหวะ ไม่ให้เบราว์เซอร์ทิ้งไฟล์ที่สั่งถี่เกินไป
      }
      setWork(null);
      closeSave();
      toast(`ดาวน์โหลดแล้ว ${num(n)} ไฟล์ ดูได้ในโฟลเดอร์ดาวน์โหลดของเครื่อง` + asIsNote(pr), pr.asIs.length ? 'error' : '');
      return;
    } catch (e) { saveFail(e); }
    if (gen === save.gen) { setWork(null); saveLabels(); }
  };
  $('saveZip').onclick = async () => {
    if (save.work) return;
    const gen = save.gen, pr = makeProducer(save.items, null);
    setWork('zip');
    try {
      const zip = new JSZip();
      let f, n = 0;
      while ((f = await pr.next())) {
        if (gen !== save.gen) return;
        zip.file(f.name, f);
        $('saveZip').textContent = `กำลังเตรียมไฟล์ .zip ${num(++n)}/${num(pr.total)}`;
      }
      $('saveZip').textContent = 'กำลังสร้างไฟล์ .zip...';
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      if (gen !== save.gen) return;
      download(blob, state.settings.wm.on ? 'PCSK-PHOTO.zip' : 'รูปที่คัดแล้ว.zip');
      setWork(null);
      closeSave();
      if (pr.asIs.length) toast(asIsNote(pr).slice(3), 'error');
      return;
    } catch (e) { saveFail(e); }
    if (gen === save.gen) { setWork(null); saveLabels(); }
  };

  function saveLabels() {
    shareState();
    if (save.work !== 'each') $('saveEach').textContent = `ดาวน์โหลดทั้งหมด (${num(save.total)} ไฟล์)`;
    if (save.work !== 'zip') $('saveZip').textContent = 'รวมเป็นไฟล์ .zip ไฟล์เดียว';
  }
  function saveHint(share) {
    let t;
    if (IS_IOS && share) t = `แตะ "บันทึกลงแอปรูปภาพ" แล้วเลือก "บันทึกรูปภาพ" (Save Images) รูปจะเข้าแอปรูปภาพ` + (save.total > BATCH_N ? ` ระบบเตรียมรูปให้ทีละชุด (ชุดละไม่เกิน ${BATCH_N} รูป) แตะปุ่มซ้ำจนครบ` : '');
    else if (IS_ANDROID) t = 'แตะ "ดาวน์โหลดทั้งหมด" ครั้งเดียว รูปจะอยู่ในโฟลเดอร์ Download ดูได้ในแอปแกลเลอรี (อัลบั้ม Download) ถ้าเบราว์เซอร์ถามเรื่องดาวน์โหลดหลายไฟล์ ให้กด "อนุญาต"';
    else if (IS_IOS) t = 'ไฟล์จะถูกดาวน์โหลดลงแอป Files (โฟลเดอร์ Downloads) ถ้า Safari ถามยืนยันการดาวน์โหลด ให้กดยืนยันทุกไฟล์ จากนั้นเปิดแอป Files เลือกรูป แตะแชร์ > "บันทึกรูปภาพ"';
    else t = 'ไฟล์จะถูกบันทึกแยกทีละรูปลงโฟลเดอร์ดาวน์โหลด หากเบราว์เซอร์ถามเรื่องดาวน์โหลดหลายไฟล์ ให้กด "อนุญาต"';
    if (MOBILE && save.total > MANY) t += ' · รูปเยอะขนาดนี้ ใช้คอมพิวเตอร์กับ Chrome หรือ Edge จะบันทึกลงโฟลเดอร์ได้ในครั้งเดียว';
    $('saveHint').textContent = t;
  }
  function openSave(items) {
    save.gen++;
    save.items = items;
    save.total = items.reduce((a, it) => a + (it.raw ? 2 : 1), 0);
    save.est = items.reduce((a, it) => a + it.file.size + (it.raw ? it.raw.size : 0), 0);
    save.sh = null;
    setWork(null);
    const share = shareSupported();
    $('saveTitle').textContent = `พร้อมบันทึก ${num(save.total)} ไฟล์ (${fmtSize(save.est)})`;
    $('saveShare').hidden = !share;
    $('saveZip').hidden = !window.JSZip || save.est > ZIP_MAX;
    // ปุ่มหลักอยู่บนสุดและเป็นสีเต็ม: iPhone ใช้เมนูแชร์ เครื่องอื่นใช้ดาวน์โหลด
    const shareFirst = share && IS_IOS;
    $('saveShare').classList.toggle('btn-ghost', !shareFirst);
    $('saveEach').classList.toggle('btn-ghost', shareFirst);
    $('saveShare').style.order = shareFirst ? 0 : 1;
    $('saveEach').style.order = shareFirst ? 1 : 0;
    $('saveProgress').textContent = '';
    saveHint(share);
    if (shareFirst) startShare(); // เตรียมชุดแรกทันที พอผู้ใช้อ่านคำแนะนำจบก็พร้อมแตะ
    saveLabels();
    $('saveSheet').hidden = false;
    document.body.classList.add('no-scroll');
  }
  // ปิดได้ทุกเมื่อ งานที่ค้างอยู่ (เตรียมไฟล์/ดาวน์โหลด) จะหยุด
  function closeSave() {
    save.gen++;
    save.sh = null;
    save.items = [];
    setWork(null);
    keepAwake('save', false);
    $('saveSheet').hidden = true;
    document.body.classList.remove('no-scroll');
  }
  $('saveClose').onclick = closeSave;
  $('saveSheet').addEventListener('click', e => { if (e.target === $('saveSheet')) closeSave(); });
  document.addEventListener('keydown', e => { if (!$('saveSheet').hidden && e.key === 'Escape') closeSave(); });

  $('exportBtn').onclick = async () => {
    const items = exportItems();
    if (!items.length) return;
    // เบราว์เซอร์ที่เลือกโฟลเดอร์ไม่ได้ (มือถือ, Firefox, Safari): เปิดหน้าต่างเลือกวิธีบันทึกทันที
    // ไฟล์จะถูกสร้างระหว่างบันทึกตามวิธีที่เลือก
    if (!window.showDirectoryPicker) { openSave(items); return; }
    const btn = $('exportBtn');
    const verb = state.settings.enh.on ? 'กำลังปรับภาพและบันทึก' : state.settings.wm.on ? 'กำลังใส่ลายน้ำและบันทึก' : 'กำลังบันทึก';
    const progress = (d, t) => { btn.textContent = `${verb} ${num(d)}/${num(t)}`; };
    btn.textContent = verb + '...';
    btn.disabled = true;
    state.exporting = true;
    keepAwake('export', true);
    $('restart').disabled = true;
    try {
      let dir;
      try { dir = await window.showDirectoryPicker({ id: 'cull-output', mode: 'readwrite', startIn: 'pictures' }); }
      catch (e) { if (e.name === 'AbortError') return; throw e; }
      const write = async (name, file) => {
        const fh = await dir.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(file);
        await w.close();
      };
      write.dir = dir;
      const r = await writeAll(items, write, progress);
      const extra = [state.settings.enh.on && 'ปรับแสงและสีแล้ว', state.settings.wm.on && 'มีลายน้ำ PCSK PHOTO'].filter(Boolean).join(' ');
      toast(`บันทึกแล้ว ${num(r.total)} ไฟล์${extra ? ` (${extra})` : ''} ลงโฟลเดอร์ "${dir.name}"${asIsNote(r)}`, r.asIs.length ? 'error' : '');
    } catch (e) {
      console.error(e);
      toast('บันทึกไม่สำเร็จ: ' + ((e && e.message) || e), 'error');
    } finally {
      state.exporting = false;
      keepAwake('export', false);
      $('restart').disabled = false;
      btn.disabled = false;
      btn.textContent = exportLabel();
    }
  };

  // ป้องกันการปิดหน้าโดยไม่ตั้งใจหลังคัดรูปแล้ว
  // เตือนก่อนออกเฉพาะตอนที่งานจะหายจริง: กำลังวิเคราะห์ / กำลังบันทึก
  // หรือเครื่องนี้จำผลการคัดไม่ได้ (เช่น โหมดส่วนตัว) ส่วนกรณีปกติ เปิดรูปชุดเดิมอีกครั้งผลจะกลับมาเอง
  window.addEventListener('beforeunload', e => {
    if (awake.reasons.size || (state.photos.length && !PCSKStore.usable())) { e.preventDefault(); e.returnValue = ''; }
  });

  setTimeout(() => PCSKStore.prune(), 3000); // ลบผลที่จำไว้เกิน 30 วัน

  // สำหรับการทดสอบ
  window.__cull = { state, startWith };
})();
