// ══ PRODUCTIVITY & CORE APPS (16 apps) ══

APPS.notes = function(root) {
  let notes = loadJSON('notes_list', []);
  let editingId = null;

  function render() {
    if (editingId !== null) {
      const n = notes.find(x => x.id === editingId) || { id: Date.now(), title: '', body: '' };
      root.innerHTML = `
        <div class="row">
          <button class="btn btn-sm" id="bk">← Lưu & Quay lại</button>
          <button class="btn btn-sm btn-red" id="del" style="margin-left:auto">Xóa</button>
        </div>
        <input id="nt" placeholder="Tiêu đề ghi chú..." value="${esc(n.title)}">
        <textarea id="nb" rows="10" placeholder="Nội dung ghi chú...">${esc(n.body)}</textarea>
      `;
      root.querySelector('#bk').onclick = () => {
        const title = root.querySelector('#nt').value.trim() || 'Không tiêu đề';
        const body = root.querySelector('#nb').value;
        const idx = notes.findIndex(x => x.id === n.id);
        const item = { id: n.id, title, body, ts: Date.now() };
        if (idx >= 0) notes[idx] = item; else notes.unshift(item);
        saveJSON('notes_list', notes);
        editingId = null; render();
      };
      root.querySelector('#del').onclick = () => {
        notes = notes.filter(x => x.id !== n.id);
        saveJSON('notes_list', notes);
        editingId = null; render();
      };
      return;
    }

    root.innerHTML = `
      <div class="row">
        <button class="btn btn-primary flex1" id="add">+ Tạo ghi chú mới</button>
        <span class="badge">${notes.length}</span>
      </div>
      <div id="list" class="col"></div>
    `;
    root.querySelector('#add').onclick = () => { editingId = -1; render(); };
    const list = root.querySelector('#list');
    if (!notes.length) {
      list.innerHTML = '<div class="card center muted" style="padding:28px 12px">Chưa có ghi chú nào.<br>Chạm <b>+ Tạo ghi chú mới</b> để bắt đầu.</div>';
      return;
    }
    notes.forEach(n => {
      const el = document.createElement('div');
      el.className = 'card';
      el.style.cursor = 'pointer';
      el.innerHTML = `<b>${esc(n.title)}</b><div class="muted" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(n.body || '(Trống)')}</div>`;
      el.onclick = () => { editingId = n.id; render(); };
      list.appendChild(el);
    });
  }
  render();
};

APPS.quick_note = function(root) {
  root.innerHTML = `
    <input id="qt" placeholder="Tiêu đề nhanh...">
    <textarea id="qb" rows="7" placeholder="Ghi nhanh ý tưởng..."></textarea>
    <div class="row">
      <button class="btn btn-primary flex1" id="sv">Lưu vào Ghi chú</button>
      <button class="btn" id="cp">Copy</button>
    </div>
  `;
  root.querySelector('#sv').onclick = () => {
    const body = root.querySelector('#qb').value.trim();
    if (!body) return FB.toast('Chưa có nội dung');
    const title = root.querySelector('#qt').value.trim() || body.slice(0, 28);
    const notes = loadJSON('notes_list', []);
    notes.unshift({ id: Date.now(), title, body, ts: Date.now() });
    saveJSON('notes_list', notes);
    root.querySelector('#qt').value = '';
    root.querySelector('#qb').value = '';
    FB.toast('Đã lưu ghi chú!');
  };
  root.querySelector('#cp').onclick = () => FB.copy(root.querySelector('#qb').value);
};

APPS.lists = function(root) {
  let items = loadJSON('todo_items', [{ id: 1, text: 'Thử mở Terminal trong FloatBox', done: false }]);
  function render() {
    root.innerHTML = `
      <div class="row">
        <input id="inp" placeholder="Thêm việc cần làm...">
        <button class="btn btn-primary" id="add">+</button>
      </div>
      <div id="ll" class="col"></div>
      <div class="row">
        <span class="muted flex1">${items.filter(x => x.done).length}/${items.length} hoàn thành</span>
        <button class="btn btn-sm" id="clr">Xóa đã xong</button>
      </div>
    `;
    const addFn = () => {
      const v = root.querySelector('#inp').value.trim();
      if (!v) return;
      items.unshift({ id: Date.now(), text: v, done: false });
      saveJSON('todo_items', items); render();
    };
    root.querySelector('#add').onclick = addFn;
    root.querySelector('#inp').onkeydown = e => { if (e.key === 'Enter') addFn(); };
    root.querySelector('#clr').onclick = () => {
      items = items.filter(x => !x.done);
      saveJSON('todo_items', items); render();
    };
    const ll = root.querySelector('#ll');
    items.forEach(it => {
      const el = document.createElement('div');
      el.className = 'list-item';
      el.innerHTML = `
        <input type="checkbox" ${it.done ? 'checked' : ''} style="width:18px;height:18px">
        <span class="flex1" style="${it.done ? 'text-decoration:line-through;color:#64748b' : ''}">${esc(it.text)}</span>
        <button class="btn btn-sm btn-red">✕</button>
      `;
      el.querySelector('input').onchange = e => { it.done = e.target.checked; saveJSON('todo_items', items); render(); };
      el.querySelector('button').onclick = () => { items = items.filter(x => x.id !== it.id); saveJSON('todo_items', items); render(); };
      ll.appendChild(el);
    });
  }
  render();
};

APPS.text_editor = function(root) {
  const imported = loadJSON('last_imported_text', null);
  const saved = FB.loadData('text_editor_buf') || '';
  const initialName = imported ? imported.fileName : 'untitled.txt';
  const initialText = imported ? imported.content : saved;
  if (imported) FB.saveData('last_imported_text', '');

  root.innerHTML = `
    <div class="row">
      <input id="fn" value="${esc(initialName)}" style="flex:1">
      <button class="btn btn-sm btn-primary" id="sv">Lưu</button>
      <button class="btn btn-sm" id="imp">Mở</button>
    </div>
    <textarea id="ed" class="mono" rows="12" placeholder="Nhập hoặc chỉnh sửa văn bản...">${esc(initialText)}</textarea>
    <div class="row">
      <span class="muted flex1" id="st">0 ký tự · 0 từ · 1 dòng</span>
      <button class="btn btn-sm" id="cp">Copy</button>
      <button class="btn btn-sm" id="clr">Xóa</button>
    </div>
  `;
  const ed = root.querySelector('#ed');
  const st = root.querySelector('#st');
  function updateStats() {
    const v = ed.value;
    const words = v.trim() ? v.trim().split(/\s+/).length : 0;
    const lines = v.split('\n').length;
    st.textContent = `${v.length} ký tự · ${words} từ · ${lines} dòng`;
    FB.saveData('text_editor_buf', v);
  }
  ed.oninput = updateStats;
  updateStats();
  root.querySelector('#sv').onclick = () => {
    const ok = FB.writeFileText(root.querySelector('#fn').value.trim() || 'note.txt', ed.value);
    FB.toast(ok ? 'Đã lưu tệp!' : 'Lỗi lưu tệp');
  };
  root.querySelector('#imp').onclick = () => FB.pickFile();
  root.querySelector('#cp').onclick = () => FB.copy(ed.value);
  root.querySelector('#clr').onclick = () => { ed.value = ''; updateStats(); };
};

APPS.snippets = function(root) {
  let list = loadJSON('snippets', ['Xin chào!', 'Cảm ơn bạn rất nhiều.']);
  function render() {
    root.innerHTML = `
      <div class="row">
        <button class="btn btn-sm btn-primary" id="paste">+ Lấy từ Clipboard</button>
        <input id="inp" placeholder="Hoặc nhập mẫu câu...">
        <button class="btn btn-sm" id="add">Thêm</button>
      </div>
      <div id="sl" class="col"></div>
    `;
    root.querySelector('#paste').onclick = () => {
      const p = FB.paste();
      if (!p) return FB.toast('Clipboard trống');
      list.unshift(p); saveJSON('snippets', list); render();
    };
    root.querySelector('#add').onclick = () => {
      const v = root.querySelector('#inp').value.trim();
      if (!v) return;
      list.unshift(v); saveJSON('snippets', list); render();
    };
    const sl = root.querySelector('#sl');
    list.forEach((s, i) => {
      const el = document.createElement('div');
      el.className = 'list-item';
      el.innerHTML = `<span class="flex1" style="word-break:break-word">${esc(s)}</span><button class="btn btn-sm">Copy</button><button class="btn btn-sm btn-red">✕</button>`;
      el.querySelectorAll('button')[0].onclick = () => FB.copy(s);
      el.querySelectorAll('button')[1].onclick = () => { list.splice(i, 1); saveJSON('snippets', list); render(); };
      sl.appendChild(el);
    });
  }
  render();
};

APPS.doc_viewer = function(root) {
  root.innerHTML = `
    <div class="row">
      <button class="btn btn-primary flex1" id="pick">📂 Chọn tệp tài liệu (.txt, .md, .json, .html, .zip, .apk)</button>
    </div>
    <div class="card muted" id="dv" style="white-space:pre-wrap;min-height:180px">Hỗ trợ xem nhanh nội dung tệp văn bản, mã nguồn, JSON, Markdown hoặc mở plugin trực tiếp từ bộ nhớ máy.</div>
  `;
  root.querySelector('#pick').onclick = () => FB.pickFile();
  const last = loadJSON('last_imported_text', null);
  if (last) {
    root.querySelector('#dv').textContent = `=== ${last.fileName} ===\n\n${last.content}`;
  }
};

APPS.calculator = function(root) {
  let expr = '';
  let hist = loadJSON('calc_hist', []);
  root.innerHTML = `
    <div class="card" style="text-align:right;background:#020617">
      <div class="muted" id="ce" style="min-height:16px;word-break:break-all"></div>
      <div id="cr" style="font-size:26px;font-weight:700;color:#38bdf8;word-break:break-all">0</div>
    </div>
    <div class="grid4" id="keys"></div>
    <div class="muted" id="ch" style="max-height:70px;overflow:auto"></div>
  `;
  const keys = [
    'C','⌫','(',')',
    'sin','cos','√','÷',
    '7','8','9','×',
    '4','5','6','-',
    '1','2','3','+',
    '%','0','.','='
  ];
  const ce = root.querySelector('#ce');
  const cr = root.querySelector('#cr');
  const ch = root.querySelector('#ch');
  function evalExpr(s) {
    const clean = s.replace(/×/g, '*').replace(/÷/g, '/').replace(/√/g, 'Math.sqrt').replace(/sin/g, 'Math.sin').replace(/cos/g, 'Math.cos').replace(/%/g, '/100');
    return Function('"use strict";return (' + clean + ')')();
  }
  function update() {
    ce.textContent = expr || '';
    ch.innerHTML = hist.slice(0, 4).map(h => `<div>${esc(h)}</div>`).join('');
  }
  const box = root.querySelector('#keys');
  keys.forEach(k => {
    const b = document.createElement('button');
    b.className = 'btn ' + (k === '=' ? 'btn-primary' : (k === 'C' ? 'btn-red' : ''));
    b.textContent = k;
    b.style.padding = '11px 0';
    b.onclick = () => {
      FB.vibrate(15);
      if (k === 'C') { expr = ''; cr.textContent = '0'; }
      else if (k === '⌫') { expr = expr.slice(0, -1); }
      else if (k === '√' || k === 'sin' || k === 'cos') { expr += k + '('; }
      else if (k === '=') {
        try {
          const r = evalExpr(expr);
          const out = Number.isFinite(r) ? String(Math.round(r * 1e10) / 1e10) : 'Lỗi';
          hist.unshift(`${expr} = ${out}`);
          saveJSON('calc_hist', hist.slice(0, 20));
          cr.textContent = out;
          expr = out === 'Lỗi' ? '' : out;
        } catch(e) { cr.textContent = 'Lỗi'; }
      } else { expr += k; }
      update();
    };
    box.appendChild(b);
  });
  update();
};

APPS.translate = function(root) {
  root.innerHTML = `
    <div class="row">
      <select id="sl"><option value="vi">Tiếng Việt</option><option value="en" selected>English</option><option value="ja">日本語</option><option value="ko">한국어</option><option value="zh-CN">中文</option></select>
      <span>→</span>
      <select id="tl"><option value="vi" selected>Tiếng Việt</option><option value="en">English</option><option value="ja">日本語</option><option value="ko">한국어</option><option value="zh-CN">中文</option></select>
    </div>
    <textarea id="src" rows="3" placeholder="Nhập văn bản cần dịch..."></textarea>
    <div class="row">
      <button class="btn btn-primary flex1" id="go">Dịch nhanh</button>
      <button class="btn" id="web">Google Dịch</button>
    </div>
    <div class="card mono" id="res" style="min-height:70px;white-space:pre-wrap">Kết quả dịch sẽ hiện tại đây...</div>
  `;
  root.querySelector('#go').onclick = async () => {
    const q = root.querySelector('#src').value.trim();
    if (!q) return;
    const sl = root.querySelector('#sl').value;
    const tl = root.querySelector('#tl').value;
    const res = root.querySelector('#res');
    res.textContent = 'Đang dịch...';
    try {
      const r = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t&q=${encodeURIComponent(q)}`);
      const d = await r.json();
      res.textContent = d[0].map(x => x[0]).join('');
    } catch(e) {
      res.textContent = 'Không kết nối được mạng. Hãy nhấn nút Google Dịch để mở trực tiếp.';
    }
  };
  root.querySelector('#web').onclick = () => {
    const q = encodeURIComponent(root.querySelector('#src').value.trim());
    const sl = root.querySelector('#sl').value;
    const tl = root.querySelector('#tl').value;
    FB.openUrl(`https://translate.google.com/?sl=${sl}&tl=${tl}&text=${q}`);
  };
};

APPS.calendar = function(root) {
  let d = new Date();
  let notes = loadJSON('cal_notes', {});
  function render() {
    const y = d.getFullYear(), m = d.getMonth();
    const first = new Date(y, m, 1).getDay();
    const days = new Date(y, m + 1, 0).getDate();
    const today = new Date();
    root.innerHTML = `
      <div class="row">
        <button class="btn btn-sm" id="prev">◀</button>
        <b class="flex1 center">Tháng ${m + 1} / ${y}</b>
        <button class="btn btn-sm" id="next">▶</button>
      </div>
      <div id="grid" style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px;text-align:center"></div>
      <div id="dn" class="card muted">Chạm vào một ngày để ghi chú lịch.</div>
    `;
    root.querySelector('#prev').onclick = () => { d.setMonth(d.getMonth() - 1); render(); };
    root.querySelector('#next').onclick = () => { d.setMonth(d.getMonth() + 1); render(); };
    const g = root.querySelector('#grid');
    ['CN','T2','T3','T4','T5','T6','T7'].forEach(w => g.innerHTML += `<div class="muted" style="font-size:10px;padding:3px">${w}</div>`);
    for (let i = 0; i < first; i++) g.innerHTML += '<div></div>';
    for (let day = 1; day <= days; day++) {
      const key = `${y}-${m + 1}-${day}`;
      const isToday = day === today.getDate() && m === today.getMonth() && y === today.getFullYear();
      const hasNote = !!notes[key];
      const cell = document.createElement('div');
      cell.className = 'btn btn-sm';
      cell.style.padding = '6px 0';
      if (isToday) cell.style.background = '#0284c7';
      else if (hasNote) cell.style.borderColor = '#facc15';
      cell.textContent = day + (hasNote ? '•' : '');
      cell.onclick = () => {
        const cur = notes[key] || '';
        const dn = root.querySelector('#dn');
        dn.innerHTML = `<b>Ngày ${day}/${m+1}/${y}</b><input id="ci" value="${esc(cur)}" placeholder="Ghi chú ngày này..." style="margin:6px 0"><button class="btn btn-sm btn-primary" id="cs">Lưu</button>`;
        dn.querySelector('#cs').onclick = () => {
          const val = dn.querySelector('#ci').value.trim();
          if (val) notes[key] = val; else delete notes[key];
          saveJSON('cal_notes', notes); render();
        };
      };
      g.appendChild(cell);
    }
  }
  render();
};

APPS.clock = function(root) {
  root.innerHTML = `
    <div class="card center" style="padding:18px">
      <div id="tm" style="font-size:36px;font-weight:800;color:#38bdf8;font-variant-numeric:tabular-nums">00:00:00</div>
      <div id="dt" class="muted" style="margin-top:4px"></div>
    </div>
    <div class="grid2" id="wc"></div>
  `;
  const zones = [['Hà Nội', 7], ['Tokyo', 9], ['London', 0], ['New York', -5]];
  function tick() {
    const now = new Date();
    root.querySelector('#tm').textContent = now.toLocaleTimeString('vi-VN', { hour12: false });
    root.querySelector('#dt').textContent = now.toLocaleDateString('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const utc = now.getTime() + now.getTimezoneOffset() * 60000;
    root.querySelector('#wc').innerHTML = zones.map(([name, off]) => {
      const t = new Date(utc + off * 3600000);
      return `<div class="card center"><div class="muted">${name}</div><b>${t.toLocaleTimeString('vi-VN', { hour12: false, hour: '2-digit', minute: '2-digit' })}</b></div>`;
    }).join('');
  }
  tick();
  setInterval(tick, 1000);
};

APPS.stopwatch = function(root) {
  let running = false, start = 0, elapsed = 0, timer = null, laps = [];
  root.innerHTML = `
    <div class="card center" style="padding:16px">
      <div id="sw" style="font-size:34px;font-weight:800;color:#38bdf8;font-variant-numeric:tabular-nums">00:00.00</div>
    </div>
    <div class="grid3">
      <button class="btn btn-primary" id="tg">Bắt đầu</button>
      <button class="btn" id="lp">Vòng</button>
      <button class="btn btn-red" id="rs">Đặt lại</button>
    </div>
    <div id="laps" class="col" style="max-height:130px;overflow:auto"></div>
  `;
  const fmt = ms => {
    const m = Math.floor(ms / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const cs = Math.floor((ms % 1000) / 10);
    return `${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}.${String(cs).padStart(2,'0')}`;
  };
  root.querySelector('#tg').onclick = () => {
    if (!running) {
      running = true; start = Date.now() - elapsed;
      timer = setInterval(() => { elapsed = Date.now() - start; root.querySelector('#sw').textContent = fmt(elapsed); }, 30);
      root.querySelector('#tg').textContent = 'Tạm dừng';
    } else {
      running = false; clearInterval(timer);
      root.querySelector('#tg').textContent = 'Tiếp tục';
    }
  };
  root.querySelector('#lp').onclick = () => {
    if (!elapsed) return;
    laps.unshift(`#${laps.length + 1}  —  ${fmt(elapsed)}`);
    root.querySelector('#laps').innerHTML = laps.map(l => `<div class="list-item mono">${l}</div>`).join('');
  };
  root.querySelector('#rs').onclick = () => {
    running = false; clearInterval(timer); elapsed = 0; laps = [];
    root.querySelector('#sw').textContent = '00:00.00';
    root.querySelector('#tg').textContent = 'Bắt đầu';
    root.querySelector('#laps').innerHTML = '';
  };
};

APPS.countdown = function(root) {
  let left = 60, timer = null;
  root.innerHTML = `
    <div class="card center" style="padding:16px">
      <div id="cd" style="font-size:38px;font-weight:800;color:#fbbf24">01:00</div>
    </div>
    <div class="grid4">
      <button class="btn btn-sm" data-s="30">30s</button>
      <button class="btn btn-sm" data-s="60">1p</button>
      <button class="btn btn-sm" data-s="300">5p</button>
      <button class="btn btn-sm" data-s="600">10p</button>
    </div>
    <div class="row">
      <input id="sec" type="number" placeholder="Giây tùy chỉnh..." value="60">
      <button class="btn btn-primary" id="st">Bắt đầu</button>
      <button class="btn btn-red" id="sp">Dừng</button>
    </div>
  `;
  const fmt = s => `${String(Math.floor(s / 60)).padStart(2,'0')}:${String(s % 60).padStart(2,'0')}`;
  root.querySelectorAll('[data-s]').forEach(b => b.onclick = () => {
    left = parseInt(b.dataset.s); root.querySelector('#sec').value = left; root.querySelector('#cd').textContent = fmt(left);
  });
  root.querySelector('#st').onclick = () => {
    clearInterval(timer);
    left = Math.max(1, parseInt(root.querySelector('#sec').value) || 60);
    root.querySelector('#cd').textContent = fmt(left);
    timer = setInterval(() => {
      left--;
      root.querySelector('#cd').textContent = fmt(Math.max(0, left));
      if (left <= 0) { clearInterval(timer); FB.vibrate(500); FB.toast('Hết giờ đếm ngược!'); }
    }, 1000);
  };
  root.querySelector('#sp').onclick = () => clearInterval(timer);
};

APPS.pomodoro = function(root) {
  let left = 25 * 60, timer = null, mode = 'Tập trung';
  root.innerHTML = `
    <div class="card center" style="padding:16px">
      <div class="badge" id="pm">${mode}</div>
      <div id="pt" style="font-size:40px;font-weight:800;color:#f87171;margin-top:6px">25:00</div>
    </div>
    <div class="grid3">
      <button class="btn btn-sm" id="m1">25p Học</button>
      <button class="btn btn-sm" id="m2">5p Nghỉ</button>
      <button class="btn btn-sm" id="m3">15p Nghỉ dài</button>
    </div>
    <div class="grid2">
      <button class="btn btn-primary" id="go">Bắt đầu</button>
      <button class="btn" id="pa">Tạm dừng</button>
    </div>
  `;
  const fmt = s => `${String(Math.floor(s / 60)).padStart(2,'0')}:${String(s % 60).padStart(2,'0')}`;
  function setMode(sec, label) {
    clearInterval(timer); timer = null; left = sec; mode = label;
    root.querySelector('#pm').textContent = label;
    root.querySelector('#pt').textContent = fmt(left);
  }
  root.querySelector('#m1').onclick = () => setMode(25 * 60, 'Tập trung');
  root.querySelector('#m2').onclick = () => setMode(5 * 60, 'Nghỉ ngắn');
  root.querySelector('#m3').onclick = () => setMode(15 * 60, 'Nghỉ dài');
  root.querySelector('#go').onclick = () => {
    if (timer) return;
    timer = setInterval(() => {
      left--;
      root.querySelector('#pt').textContent = fmt(Math.max(0, left));
      if (left <= 0) { clearInterval(timer); timer = null; FB.vibrate(400); FB.toast('Hoàn thành phiên ' + mode); }
    }, 1000);
  };
  root.querySelector('#pa').onclick = () => { clearInterval(timer); timer = null; };
};

APPS.counter = function(root) {
  let n = parseInt(FB.loadData('counter_val') || '0') || 0;
  root.innerHTML = `
    <div class="card center" id="tap" style="padding:26px;cursor:pointer">
      <div class="muted">Chạm vào số để +1</div>
      <div id="cv" style="font-size:52px;font-weight:800;color:#a78bfa">${n}</div>
    </div>
    <div class="grid3">
      <button class="btn btn-red" id="sub">-1</button>
      <button class="btn" id="rst">Về 0</button>
      <button class="btn btn-green" id="add">+1</button>
    </div>
  `;
  const upd = () => { root.querySelector('#cv').textContent = n; FB.saveData('counter_val', String(n)); FB.vibrate(15); };
  root.querySelector('#tap').onclick = () => { n++; upd(); };
  root.querySelector('#add').onclick = () => { n++; upd(); };
  root.querySelector('#sub').onclick = () => { n--; upd(); };
  root.querySelector('#rst').onclick = () => { n = 0; upd(); };
};

APPS.bookmarks = function(root) {
  let bm = loadJSON('bookmarks', [
    { name: 'YouTube', url: 'https://m.youtube.com' },
    { name: 'GitHub', url: 'https://github.com' },
    { name: 'Google', url: 'https://www.google.com' }
  ]);
  function render() {
    root.innerHTML = `
      <div class="row"><input id="bn" placeholder="Tên..."><input id="bu" placeholder="https://..."></div>
      <button class="btn btn-primary" id="add">+ Lưu dấu trang</button>
      <div id="bl" class="col"></div>
    `;
    root.querySelector('#add').onclick = () => {
      const name = root.querySelector('#bn').value.trim();
      let url = root.querySelector('#bu').value.trim();
      if (!url) return;
      if (!url.startsWith('http')) url = 'https://' + url;
      bm.unshift({ name: name || url, url }); saveJSON('bookmarks', bm); render();
    };
    const bl = root.querySelector('#bl');
    bm.forEach((b, i) => {
      const el = document.createElement('div');
      el.className = 'list-item';
      el.innerHTML = `<div class="flex1"><b>${esc(b.name)}</b><div class="muted">${esc(b.url)}</div></div><button class="btn btn-sm btn-primary">Mở</button><button class="btn btn-sm btn-red">✕</button>`;
      el.querySelectorAll('button')[0].onclick = () => FB.openUrl(b.url);
      el.querySelectorAll('button')[1].onclick = () => { bm.splice(i, 1); saveJSON('bookmarks', bm); render(); };
      bl.appendChild(el);
    });
  }
  render();
};

APPS.tracker = function(root) {
  let logs = loadJSON('time_tracker', []);
  let active = null, startedAt = 0, iv = null;
  function render() {
    root.innerHTML = `
      <div class="row">
        <input id="act" placeholder="Tên hoạt động (vd: Học bài)...">
        <button class="btn ${active ? 'btn-red' : 'btn-green'}" id="tg">${active ? 'Dừng' : 'Bắt đầu'}</button>
      </div>
      <div class="card center" id="live">${active ? 'Đang theo dõi: <b>' + esc(active) + '</b>' : 'Chưa bắt đầu phiên theo dõi.'}</div>
      <div id="tl" class="col"></div>
    `;
    root.querySelector('#tg').onclick = () => {
      if (!active) {
        active = root.querySelector('#act').value.trim() || 'Phiên làm việc';
        startedAt = Date.now();
        iv = setInterval(() => {
          const s = Math.floor((Date.now() - startedAt) / 1000);
          root.querySelector('#live').innerHTML = `Đang chạy: <b>${esc(active)}</b> — ${s}s`;
        }, 1000);
      } else {
        clearInterval(iv);
        const dur = Math.floor((Date.now() - startedAt) / 1000);
        logs.unshift({ name: active, dur, ts: new Date().toLocaleTimeString('vi-VN') });
        saveJSON('time_tracker', logs.slice(0, 30));
        active = null;
      }
      render();
    };
    const tl = root.querySelector('#tl');
    logs.forEach(l => {
      tl.innerHTML += `<div class="list-item"><span class="flex1">${esc(l.name)}</span><span class="badge">${l.dur}s</span><span class="muted">${esc(l.ts)}</span></div>`;
    });
  }
  render();
};
