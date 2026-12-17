// ══ 24 NEW UTILITY & DEV TOOLS ══

APPS.unit_converter = function(root) {
  const units = {
    length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, in: 0.0254, ft: 0.3048, mi: 1609.34 },
    weight: { kg: 1, g: 0.001, mg: 0.000001, lb: 0.453592, oz: 0.0283495, t: 1000 },
    data: { B: 1, KB: 1024, MB: 1048576, GB: 1073741824, TB: 1099511627776 },
    time: { s: 1, min: 60, h: 3600, day: 86400, week: 604800 }
  };
  root.innerHTML = `
    <select id="cat"><option value="length">Độ dài</option><option value="weight">Khối lượng</option><option value="data">Dữ liệu (MB/GB)</option><option value="time">Thời gian</option></select>
    <input id="val" type="number" value="1">
    <div class="row"><select id="u1"></select><span>→</span><select id="u2"></select></div>
    <div class="card center" id="res" style="font-size:20px;font-weight:800;color:#38bdf8">1</div>
  `;
  const cat = root.querySelector('#cat'), u1 = root.querySelector('#u1'), u2 = root.querySelector('#u2'), val = root.querySelector('#val'), res = root.querySelector('#res');
  function fill() {
    const keys = Object.keys(units[cat.value]);
    u1.innerHTML = u2.innerHTML = keys.map(k => `<option value="${k}">${k}</option>`).join('');
    if (keys[1]) u2.value = keys[1];
    calc();
  }
  function calc() {
    const m = units[cat.value];
    const v = parseFloat(val.value) || 0;
    const out = (v * m[u1.value]) / m[u2.value];
    res.textContent = `${Number(out.toPrecision(8))} ${u2.value}`;
  }
  cat.onchange = fill; u1.onchange = calc; u2.onchange = calc; val.oninput = calc; fill();
};

APPS.currency_conv = function(root) {
  const rates = { USD: 1, VND: 25400, EUR: 0.92, JPY: 155, KRW: 1380, CNY: 7.25, GBP: 0.79, THB: 34.5 };
  root.innerHTML = `
    <input id="amt" type="number" value="10">
    <div class="row"><select id="c1"></select><span>→</span><select id="c2"></select></div>
    <div class="card center" id="res" style="font-size:22px;font-weight:800;color:#22c55e"></div>
    <div class="muted center">Tỷ giá tham khảo ngoại tuyến (USD gốc)</div>
  `;
  const ks = Object.keys(rates);
  const c1 = root.querySelector('#c1'), c2 = root.querySelector('#c2'), amt = root.querySelector('#amt');
  c1.innerHTML = c2.innerHTML = ks.map(k => `<option value="${k}">${k}</option>`).join('');
  c1.value = 'USD'; c2.value = 'VND';
  function calc() {
    const v = parseFloat(amt.value) || 0;
    const out = (v / rates[c1.value]) * rates[c2.value];
    root.querySelector('#res').textContent = `${out.toLocaleString(undefined,{maximumFractionDigits:2})} ${c2.value}`;
  }
  amt.oninput = calc; c1.onchange = calc; c2.onchange = calc; calc();
};

APPS.bmi_calc = function(root) {
  root.innerHTML = `
    <div class="grid2">
      <div><div class="muted">Cân nặng (kg)</div><input id="w" type="number" value="65"></div>
      <div><div class="muted">Chiều cao (cm)</div><input id="h" type="number" value="170"></div>
    </div>
    <button class="btn btn-primary" id="go">Tính BMI</button>
    <div class="card center" id="res">Nhập số để tính chỉ số BMI.</div>
  `;
  root.querySelector('#go').onclick = () => {
    const w = parseFloat(root.querySelector('#w').value) || 0;
    const h = (parseFloat(root.querySelector('#h').value) || 1) / 100;
    const bmi = w / (h * h);
    const cat = bmi < 18.5 ? 'Gầy' : bmi < 25 ? 'Bình thường' : bmi < 30 ? 'Thừa cân' : 'Béo phì';
    root.querySelector('#res').innerHTML = `<div style="font-size:28px;font-weight:800;color:#38bdf8">${bmi.toFixed(1)}</div><span class="badge">${cat}</span>`;
  };
};

APPS.age_calc = function(root) {
  root.innerHTML = `
    <div class="muted">Ngày sinh của bạn</div>
    <input id="bd" type="date" value="2005-01-01">
    <button class="btn btn-primary" id="go">Tính tuổi chính xác</button>
    <div class="card center" id="res"></div>
  `;
  root.querySelector('#go').onclick = () => {
    const d = new Date(root.querySelector('#bd').value);
    if (isNaN(d)) return;
    const now = new Date();
    const days = Math.floor((now - d) / 86400000);
    const yrs = Math.floor(days / 365.25);
    root.querySelector('#res').innerHTML = `<b>${yrs} tuổi</b><div class="muted">Đã sống khoảng ${days.toLocaleString()} ngày</div>`;
  };
};

APPS.percentage_calc = function(root) {
  root.innerHTML = `
    <div class="card col"><b>Tính % giảm giá / phần trăm</b>
      <div class="row"><input id="p" type="number" value="20" placeholder="%"><span>% của</span><input id="t" type="number" value="500000" placeholder="Số gốc"></div>
      <div class="card center" id="r1" style="color:#facc15;font-weight:800;font-size:18px"></div>
    </div>
  `;
  const calc = () => {
    const p = parseFloat(root.querySelector('#p').value) || 0;
    const t = parseFloat(root.querySelector('#t').value) || 0;
    const amt = t * p / 100;
    root.querySelector('#r1').innerHTML = `${p}% = ${amt.toLocaleString()}<br><span class="muted">Sau giảm: ${(t - amt).toLocaleString()}</span>`;
  };
  root.querySelector('#p').oninput = calc; root.querySelector('#t').oninput = calc; calc();
};

APPS.loan_calc = function(root) {
  root.innerHTML = `
    <div class="grid2">
      <div><div class="muted">Số tiền vay</div><input id="pr" type="number" value="100000000"></div>
      <div><div class="muted">Lãi %/năm</div><input id="ir" type="number" value="9"></div>
      <div><div class="muted">Số tháng</div><input id="mo" type="number" value="12"></div>
      <button class="btn btn-primary" id="go" style="margin-top:16px">Tính</button>
    </div>
    <div class="card center" id="res"></div>
  `;
  root.querySelector('#go').onclick = () => {
    const P = parseFloat(root.querySelector('#pr').value) || 0;
    const r = (parseFloat(root.querySelector('#ir').value) || 0) / 100 / 12;
    const n = Math.max(1, parseInt(root.querySelector('#mo').value) || 1);
    const m = r > 0 ? P * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1) : P / n;
    root.querySelector('#res').innerHTML = `Trả mỗi tháng: <b style="color:#38bdf8">${Math.round(m).toLocaleString()}</b><div class="muted">Tổng lãi: ${Math.round(m * n - P).toLocaleString()}</div>`;
  };
};

APPS.text_tools = function(root) {
  root.innerHTML = `
    <textarea id="tx" rows="5" placeholder="Nhập văn bản..."></textarea>
    <div class="grid3">
      <button class="btn btn-sm" id="up">IN HOA</button>
      <button class="btn btn-sm" id="lo">chữ thường</button>
      <button class="btn btn-sm" id="na">Bỏ dấu TV</button>
      <button class="btn btn-sm" id="dd">Bỏ trùng dòng</button>
      <button class="btn btn-sm" id="sr">Sắp xếp A-Z</button>
      <button class="btn btn-sm btn-primary" id="cp">Copy</button>
    </div>
  `;
  const tx = root.querySelector('#tx');
  root.querySelector('#up').onclick = () => tx.value = tx.value.toUpperCase();
  root.querySelector('#lo').onclick = () => tx.value = tx.value.toLowerCase();
  root.querySelector('#na').onclick = () => tx.value = tx.value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
  root.querySelector('#dd').onclick = () => tx.value = [...new Set(tx.value.split('\n'))].join('\n');
  root.querySelector('#sr').onclick = () => tx.value = tx.value.split('\n').sort().join('\n');
  root.querySelector('#cp').onclick = () => FB.copy(tx.value);
};

APPS.diff_checker = function(root) {
  root.innerHTML = `
    <div class="grid2"><textarea id="a" rows="4" placeholder="Văn bản A"></textarea><textarea id="b" rows="4" placeholder="Văn bản B"></textarea></div>
    <button class="btn btn-primary" id="go">So sánh từng dòng</button>
    <div class="card mono" id="out" style="max-height:140px;overflow:auto"></div>
  `;
  root.querySelector('#go').onclick = () => {
    const la = root.querySelector('#a').value.split('\n');
    const lb = root.querySelector('#b').value.split('\n');
    const max = Math.max(la.length, lb.length);
    let html = '';
    for (let i = 0; i < max; i++) {
      if (la[i] === lb[i]) html += `<div style="color:#94a3b8">${i+1}: ${esc(la[i]||'')}</div>`;
      else html += `<div style="color:#f87171">- ${esc(la[i]||'')}</div><div style="color:#4ade80">+ ${esc(lb[i]||'')}</div>`;
    }
    root.querySelector('#out').innerHTML = html;
  };
};

APPS.regex_tester = function(root) {
  root.innerHTML = `
    <div class="row"><input id="re" placeholder="Regex (vd: \\d+)" value="\\d+"><input id="fl" value="g" style="width:48px"></div>
    <textarea id="tx" rows="4">Có 3 quả táo và 12 quả cam.</textarea>
    <button class="btn btn-primary" id="go">Kiểm tra</button>
    <div class="card mono" id="out"></div>
  `;
  root.querySelector('#go').onclick = () => {
    try {
      const m = root.querySelector('#tx').value.match(new RegExp(root.querySelector('#re').value, root.querySelector('#fl').value));
      root.querySelector('#out').textContent = m ? `Khớp (${m.length}): ${JSON.stringify(m)}` : 'Không khớp';
    } catch(e) { root.querySelector('#out').textContent = 'Lỗi regex: ' + e.message; }
  };
};

APPS.color_picker = function(root) {
  root.innerHTML = `
    <div class="row"><input type="color" id="cp" value="#38bdf8" style="height:48px;width:72px"><div class="flex1 col"><div class="card mono" id="hx">#38BDF8</div><div class="card mono muted" id="rg">rgb(56, 189, 248)</div></div></div>
    <button class="btn btn-primary" id="copy">Copy mã HEX</button>
  `;
  const cp = root.querySelector('#cp');
  cp.oninput = () => {
    const h = cp.value.toUpperCase();
    root.querySelector('#hx').textContent = h;
    const r = parseInt(h.slice(1,3),16), g = parseInt(h.slice(3,5),16), b = parseInt(h.slice(5,7),16);
    root.querySelector('#rg').textContent = `rgb(${r}, ${g}, ${b})`;
  };
  root.querySelector('#copy').onclick = () => FB.copy(cp.value.toUpperCase());
};

APPS.hash_gen = function(root) {
  root.innerHTML = `
    <textarea id="in" rows="3" placeholder="Nhập chuỗi để tạo Hash SHA-256..."></textarea>
    <button class="btn btn-primary" id="go">Tạo SHA-256 & SHA-1</button>
    <div class="card mono" id="out" style="word-break:break-all"></div>
  `;
  async function digest(algo, text) {
    const buf = await crypto.subtle.digest(algo, new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  root.querySelector('#go').onclick = async () => {
    const t = root.querySelector('#in').value;
    try {
      const s256 = await digest('SHA-256', t);
      const s1 = await digest('SHA-1', t);
      root.querySelector('#out').innerHTML = `<b>SHA-256:</b><br>${s256}<br><br><b>SHA-1:</b><br>${s1}`;
    } catch(e) { root.querySelector('#out').textContent = 'WebCrypto không khả dụng trong ngữ cảnh này.'; }
  };
};

APPS.jwt_decoder = function(root) {
  root.innerHTML = `
    <textarea id="jt" rows="4" placeholder="Dán mã JWT (xxx.yyy.zzz)..."></textarea>
    <button class="btn btn-primary" id="go">Giải mã JWT</button>
    <pre class="card mono" id="out" style="white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto"></pre>
  `;
  root.querySelector('#go').onclick = () => {
    try {
      const parts = root.querySelector('#jt').value.trim().split('.');
      const dec = p => JSON.stringify(JSON.parse(atob(p.replace(/-/g,'+').replace(/_/g,'/'))), null, 2);
      root.querySelector('#out').textContent = `HEADER:\n${dec(parts[0])}\n\nPAYLOAD:\n${dec(parts[1])}`;
    } catch(e) { root.querySelector('#out').textContent = 'JWT không hợp lệ'; }
  };
};

APPS.cron_helper = function(root) {
  root.innerHTML = `
    <div class="row wrap">
      <span class="chip" data-c="* * * * *">Mỗi phút</span>
      <span class="chip" data-c="0 * * * *">Mỗi giờ</span>
      <span class="chip" data-c="0 8 * * *">8h sáng</span>
      <span class="chip" data-c="0 0 * * 0">Chủ nhật</span>
    </div>
    <input id="cr" class="mono" value="*/5 * * * *">
    <div class="card mono" id="out">phút · giờ · ngày · tháng · thứ</div>
  `;
  root.querySelectorAll('[data-c]').forEach(c => c.onclick = () => { root.querySelector('#cr').value = c.dataset.c; FB.copy(c.dataset.c); });
};

APPS.ip_network = function(root) {
  root.innerHTML = `<button class="btn btn-primary" id="go">Kiểm tra IP công khai</button><div class="card mono center" id="out">---</div>`;
  root.querySelector('#go').onclick = async () => {
    const out = root.querySelector('#out'); out.textContent = 'Đang kiểm tra...';
    try {
      const r = await fetch('https://api.ipify.org?format=json');
      const d = await r.json();
      out.innerHTML = `<b style="font-size:20px;color:#38bdf8">${esc(d.ip)}</b>`;
    } catch(e) { out.textContent = 'Không có kết nối mạng.'; }
  };
};

APPS.weather = function(root) {
  root.innerHTML = `
    <div class="row"><input id="city" value="Hanoi" placeholder="Tên thành phố..."><button class="btn btn-primary btn-sm" id="go">Xem</button></div>
    <div class="card center" id="out">Nhấn Xem để lấy thời tiết trực tiếp.</div>
  `;
  root.querySelector('#go').onclick = async () => {
    const out = root.querySelector('#out'); out.textContent = 'Đang tải...';
    try {
      const r = await fetch('https://api.open-meteo.com/v1/forecast?latitude=21.0285&longitude=105.8542&current_weather=true');
      const d = await r.json();
      const cw = d.current_weather;
      out.innerHTML = `<div style="font-size:28px;font-weight:800;color:#38bdf8">${cw.temperature}°C</div><div>Gió: ${cw.windspeed} km/h</div>`;
    } catch(e) { out.textContent = 'Không có mạng để tải thời tiết.'; }
  };
};

APPS.world_clock = function(root) {
  const zones = [['Hà Nội',7],['Singapore',8],['Tokyo',9],['Seoul',9],['Sydney',11],['Dubai',4],['London',0],['Paris',1],['New York',-5],['Los Angeles',-8]];
  root.innerHTML = '<div id="wc" class="grid2"></div>';
  function tick() {
    const now = new Date(), utc = now.getTime() + now.getTimezoneOffset() * 60000;
    root.querySelector('#wc').innerHTML = zones.map(([n,o]) => {
      const t = new Date(utc + o * 3600000);
      return `<div class="card center"><div class="muted">${n}</div><b>${t.toLocaleTimeString('vi-VN',{hour12:false,hour:'2-digit',minute:'2-digit'})}</b></div>`;
    }).join('');
  }
  tick(); setInterval(tick, 10000);
};

APPS.morse_code = function(root) {
  const map = { A:'.-',B:'-...',C:'-.-.',D:'-..',E:'.',F:'..-.',G:'--.',H:'....',I:'..',J:'.---',K:'-.-',L:'.-..',M:'--',N:'-.',O:'---',P:'.--.',Q:'--.-',R:'.-.',S:'...',T:'-',U:'..-',V:'...-',W:'.--',X:'-..-',Y:'-.--',Z:'--..','0':'-----','1':'.----','2':'..---','3':'...--','4':'....-','5':'.....','6':'-....','7':'--...','8':'---..','9':'----.' };
  root.innerHTML = `<input id="in" placeholder="Nhập chữ (A-Z, 0-9)..."><div class="card mono" id="out" style="font-size:18px;color:#facc15"></div><button class="btn btn-primary" id="cp">Copy Morse</button>`;
  root.querySelector('#in').oninput = e => {
    root.querySelector('#out').textContent = e.target.value.toUpperCase().split('').map(c => c === ' ' ? '/' : (map[c] || '')).join(' ');
  };
  root.querySelector('#cp').onclick = () => FB.copy(root.querySelector('#out').textContent);
};

APPS.binary_conv = function(root) {
  root.innerHTML = `
    <input id="dec" type="number" placeholder="Số thập phân (Decimal)" value="42">
    <div class="card mono" id="out"></div>
  `;
  const upd = () => {
    const n = parseInt(root.querySelector('#dec').value) || 0;
    root.querySelector('#out').innerHTML = `BIN: <b>${n.toString(2)}</b><br>OCT: <b>${n.toString(8)}</b><br>HEX: <b>0x${n.toString(16).toUpperCase()}</b>`;
  };
  root.querySelector('#dec').oninput = upd; upd();
};

APPS.speed_test = function(root) {
  root.innerHTML = `<button class="btn btn-primary" id="go">Đo độ trễ (Ping) mạng</button><div class="card center" id="out">---</div>`;
  root.querySelector('#go').onclick = async () => {
    const out = root.querySelector('#out'); out.textContent = 'Đang đo...';
    const t0 = performance.now();
    try {
      await fetch('https://www.google.com/generate_204', { mode: 'no-cors', cache: 'no-store' });
      const ms = Math.round(performance.now() - t0);
      out.innerHTML = `<div style="font-size:28px;font-weight:800;color:#22c55e">${ms} ms</div><div class="muted">${ms < 80 ? 'Rất nhanh' : ms < 200 ? 'Bình thường' : 'Hơi chậm'}</div>`;
    } catch(e) { out.textContent = 'Không có mạng.'; }
  };
};

APPS.tts_reader = function(root) {
  root.innerHTML = `<textarea id="tx" rows="4" placeholder="Nhập câu cần đọc...">Xin chào! Tôi là trợ lý FloatBox Pro.</textarea><div class="row"><button class="btn btn-primary flex1" id="sp">🗣️ Đọc ngay</button><button class="btn btn-red" id="st">Dừng</button></div>`;
  root.querySelector('#sp').onclick = () => {
    if (!('speechSynthesis' in window)) return FB.toast('WebView chưa hỗ trợ TTS');
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(root.querySelector('#tx').value);
    u.lang = 'vi-VN'; speechSynthesis.speak(u);
  };
  root.querySelector('#st').onclick = () => window.speechSynthesis?.cancel();
};

APPS.habit_tracker = function(root) {
  let habits = loadJSON('habits', [{ name: 'Uống đủ nước', days: 3, done: false }]);
  function render() {
    root.innerHTML = `<div class="row"><input id="hn" placeholder="Thêm thói quen..."><button class="btn btn-primary" id="add">+</button></div><div id="hl" class="col"></div>`;
    root.querySelector('#add').onclick = () => {
      const n = root.querySelector('#hn').value.trim(); if (!n) return;
      habits.push({ name: n, days: 0, done: false }); saveJSON('habits', habits); render();
    };
    const hl = root.querySelector('#hl');
    habits.forEach((h, i) => {
      const el = document.createElement('div'); el.className = 'list-item';
      el.innerHTML = `<span class="flex1"><b>${esc(h.name)}</b> <span class="badge">🔥 ${h.days}</span></span><button class="btn btn-sm ${h.done?'btn-green':''}">${h.done?'✓':'Check'}</button>`;
      el.querySelector('button').onclick = () => { h.done = !h.done; h.days += h.done ? 1 : -1; saveJSON('habits', habits); render(); };
      hl.appendChild(el);
    });
  }
  render();
};

APPS.expense_log = function(root) {
  let logs = loadJSON('expenses', []);
  function render() {
    const total = logs.reduce((s, x) => s + x.amt, 0);
    root.innerHTML = `
      <div class="card center"><div class="muted">Tổng chi tiêu</div><b style="font-size:22px;color:#f87171">${total.toLocaleString()} đ</b></div>
      <div class="row"><input id="en" placeholder="Khoản chi..."><input id="ea" type="number" placeholder="Tiền" style="width:95px"><button class="btn btn-primary" id="add">+</button></div>
      <div id="el" class="col"></div>
    `;
    root.querySelector('#add').onclick = () => {
      const name = root.querySelector('#en').value.trim() || 'Chi khác';
      const amt = parseFloat(root.querySelector('#ea').value) || 0;
      if (!amt) return;
      logs.unshift({ name, amt }); saveJSON('expenses', logs); render();
    };
    const el = root.querySelector('#el');
    logs.forEach((x, i) => {
      el.innerHTML += `<div class="list-item"><span class="flex1">${esc(x.name)}</span><b>${x.amt.toLocaleString()} đ</b></div>`;
    });
  }
  render();
};

APPS.markdown_preview = function(root) {
  root.innerHTML = `<textarea id="md" rows="5"># Xin chào FloatBox\n- Viết **Markdown** cực nhanh\n- Có thể *in nghiêng*</textarea><div class="card" id="pv"></div>`;
  const md = root.querySelector('#md'), pv = root.querySelector('#pv');
  function draw() {
    pv.innerHTML = esc(md.value)
      .replace(/^# (.*)$/gm, '<h3 style="margin:4px 0;color:#38bdf8">$1</h3>')
      .replace(/\*\*(.*?)\*\*/g, '<b>$1</b>')
      .replace(/\*(.*?)\*/g, '<i>$1</i>')
      .replace(/^- (.*)$/gm, '• $1')
      .replace(/\n/g, '<br>');
  }
  md.oninput = draw; draw();
};

APPS.csv_viewer = function(root) {
  root.innerHTML = `<textarea id="csv" rows="4">Tên,Điểm,Xếp loại\nAn,9,Giỏi\nBình,7.5,Khá</textarea><button class="btn btn-primary" id="go">Hiển thị bảng</button><div id="tb" style="overflow:auto"></div>`;
  root.querySelector('#go').onclick = () => {
    const rows = root.querySelector('#csv').value.trim().split('\n').map(r => r.split(','));
    root.querySelector('#tb').innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px">${rows.map((r,i) => `<tr>${r.map(c => `<${i?'td':'th'} style="border:1px solid #334155;padding:5px;text-align:left;background:${i?'#0f172a':'#1e293b'}">${esc(c)}</${i?'td':'th'}>`).join('')}</tr>`).join('')}</table>`;
  };
};
