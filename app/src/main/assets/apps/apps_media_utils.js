// ══ MEDIA, WEB & UTILITIES (15 apps) ══

APPS.browser = function(root) {
  root.innerHTML = `
    <div class="row">
      <input id="url" value="https://www.google.com" placeholder="Nhập URL hoặc từ khóa...">
      <button class="btn btn-primary btn-sm" id="go">Đi</button>
      <button class="btn btn-sm" id="ext">↗</button>
    </div>
    <iframe id="fr" src="https://www.google.com/search?igu=1" style="width:100%;flex:1;min-height:220px;border:1px solid #334155;border-radius:8px;background:#fff"></iframe>
    <div class="row wrap">
      <span class="chip" data-u="https://www.google.com/search?igu=1">Google</span>
      <span class="chip" data-u="https://vi.m.wikipedia.org">Wikipedia</span>
      <span class="chip" data-u="https://m.youtube.com">YouTube</span>
      <span class="chip" data-u="https://github.com">GitHub</span>
    </div>
  `;
  const fr = root.querySelector('#fr');
  const inp = root.querySelector('#url');
  function nav(raw) {
    let u = (raw || '').trim();
    if (!u) return;
    if (!u.includes('.') || u.includes(' ')) u = 'https://www.google.com/search?igu=1&q=' + encodeURIComponent(u);
    else if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    inp.value = u;
    fr.src = u;
  }
  root.querySelector('#go').onclick = () => nav(inp.value);
  inp.onkeydown = e => { if (e.key === 'Enter') nav(inp.value); };
  root.querySelector('#ext').onclick = () => FB.openUrl(inp.value);
  root.querySelectorAll('[data-u]').forEach(c => c.onclick = () => nav(c.dataset.u));
};

APPS.search = function(root) {
  root.innerHTML = `
    <div class="card col">
      <b>Tìm kiếm nhanh</b>
      <div class="row">
        <input id="q" placeholder="Nhập từ khóa tìm kiếm...">
        <button class="btn btn-primary" id="go">Tìm</button>
      </div>
      <div class="grid2">
        <button class="btn btn-sm" id="s1">Google</button>
        <button class="btn btn-sm" id="s2">YouTube</button>
        <button class="btn btn-sm" id="s3">GitHub</button>
        <button class="btn btn-sm" id="s4">Wikipedia</button>
      </div>
    </div>
  `;
  const val = () => encodeURIComponent(root.querySelector('#q').value.trim());
  root.querySelector('#go').onclick = () => FB.openUrl('https://www.google.com/search?q=' + val());
  root.querySelector('#s1').onclick = () => FB.openUrl('https://www.google.com/search?q=' + val());
  root.querySelector('#s2').onclick = () => FB.openUrl('https://m.youtube.com/results?search_query=' + val());
  root.querySelector('#s3').onclick = () => FB.openUrl('https://github.com/search?q=' + val());
  root.querySelector('#s4').onclick = () => FB.openUrl('https://vi.m.wikipedia.org/wiki/Special:Search?search=' + val());
};

APPS.music = function(root) {
  root.innerHTML = `
    <div class="card center col">
      <div style="font-size:32px">🎵</div>
      <b id="mn">Chọn tệp nhạc từ máy</b>
      <input type="file" id="mf" accept="audio/*" style="margin-top:6px">
      <audio id="au" controls style="width:100%;margin-top:8px"></audio>
    </div>
    <div class="card muted center">Hỗ trợ MP3, WAV, M4A, OGG phát trực tiếp trong cửa sổ nổi.</div>
  `;
  root.querySelector('#mf').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    root.querySelector('#mn').textContent = f.name;
    const au = root.querySelector('#au');
    au.src = URL.createObjectURL(f); au.play();
  };
};

APPS.video = function(root) {
  root.innerHTML = `
    <input type="file" id="vf" accept="video/*">
    <video id="vd" controls playsinline style="width:100%;border-radius:8px;background:#000;max-height:240px"></video>
    <div class="muted center" id="vn">Chọn video MP4/WebM để phát nổi.</div>
  `;
  root.querySelector('#vf').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    root.querySelector('#vn').textContent = f.name;
    const vd = root.querySelector('#vd');
    vd.src = URL.createObjectURL(f); vd.play();
  };
};

APPS.image_viewer = function(root) {
  let scale = 1;
  root.innerHTML = `
    <div class="row">
      <input type="file" id="imf" accept="image/*" class="flex1">
      <button class="btn btn-sm" id="zm">+</button>
      <button class="btn btn-sm" id="zr">1x</button>
    </div>
    <div style="overflow:auto;background:#020617;border-radius:8px;border:1px solid #334155;flex:1;min-height:190px;display:flex;align-items:center;justify-content:center">
      <img id="img" style="max-width:100%;transition:transform .15s">
    </div>
  `;
  root.querySelector('#imf').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    scale = 1;
    const img = root.querySelector('#img');
    img.src = URL.createObjectURL(f); img.style.transform = 'scale(1)';
  };
  root.querySelector('#zm').onclick = () => { scale = Math.min(4, scale + 0.5); root.querySelector('#img').style.transform = `scale(${scale})`; };
  root.querySelector('#zr').onclick = () => { scale = 1; root.querySelector('#img').style.transform = 'scale(1)'; };
};

APPS.draw = function(root) {
  root.innerHTML = `
    <div class="row wrap">
      <input type="color" id="col" value="#38bdf8" style="width:40px;height:30px;padding:2px">
      <input type="range" id="sz" min="1" max="20" value="4" style="width:90px">
      <button class="btn btn-sm" id="er">Tẩy</button>
      <button class="btn btn-sm btn-red" id="cl">Xóa</button>
      <button class="btn btn-sm btn-primary" id="sv">PNG</button>
    </div>
    <canvas id="cv" width="320" height="240" style="background:#ffffff;width:100%"></canvas>
  `;
  const cv = root.querySelector('#cv');
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
  let drawing = false, lastX = 0, lastY = 0, erasing = false;
  const pos = e => {
    const r = cv.getBoundingClientRect();
    const p = e.touches ? e.touches[0] : e;
    return [(p.clientX - r.left) * (cv.width / r.width), (p.clientY - r.top) * (cv.height / r.height)];
  };
  const start = e => { e.preventDefault(); drawing = true; [lastX, lastY] = pos(e); };
  const move = e => {
    if (!drawing) return; e.preventDefault();
    const [x, y] = pos(e);
    ctx.strokeStyle = erasing ? '#ffffff' : root.querySelector('#col').value;
    ctx.lineWidth = parseInt(root.querySelector('#sz').value);
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(lastX, lastY); ctx.lineTo(x, y); ctx.stroke();
    [lastX, lastY] = [x, y];
  };
  const end = () => drawing = false;
  cv.addEventListener('pointerdown', start);
  cv.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  root.querySelector('#er').onclick = e => { erasing = !erasing; e.target.textContent = erasing ? 'Bút' : 'Tẩy'; };
  root.querySelector('#cl').onclick = () => { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); };
  root.querySelector('#sv').onclick = () => {
    const a = document.createElement('a'); a.download = 'floatbox_draw.png'; a.href = cv.toDataURL('image/png'); a.click();
    FB.toast('Đã xuất ảnh vẽ PNG');
  };
};

APPS.stocks = function(root) {
  root.innerHTML = `
    <div class="row">
      <b class="flex1">Crypto / Thị trường trực tiếp</b>
      <button class="btn btn-sm btn-primary" id="rf">Làm mới</button>
    </div>
    <div id="st" class="col"><div class="card muted center">Đang tải giá...</div></div>
  `;
  async function load() {
    const st = root.querySelector('#st');
    try {
      const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum,solana,tether&vs_currencies=usd&include_24hr_change=true');
      const d = await r.json();
      const map = [['BTC', d.bitcoin], ['ETH', d.ethereum], ['SOL', d.solana], ['USDT', d.tether]];
      st.innerHTML = map.map(([sym, o]) => {
        const ch = (o.usd_24h_change || 0).toFixed(2);
        const col = ch >= 0 ? '#22c55e' : '#ef4444';
        return `<div class="list-item"><b class="flex1">${sym} / USD</b><span>$${o.usd.toLocaleString()}</span><span style="color:${col};font-weight:700;min-width:58px;text-align:right">${ch >= 0 ? '+' : ''}${ch}%</span></div>`;
      }).join('');
    } catch(e) {
      st.innerHTML = '<div class="card muted center">Không có mạng để cập nhật giá. Nhấn Làm mới khi có kết nối.</div>';
    }
  }
  root.querySelector('#rf').onclick = load;
  load();
};

APPS.compass = function(root) {
  root.innerHTML = `
    <div class="card center" style="padding:18px">
      <div id="arr" style="font-size:56px;transition:transform .1s;display:inline-block">🧭</div>
      <div id="deg" style="font-size:26px;font-weight:800;color:#38bdf8;margin-top:6px">0° B</div>
      <div class="muted">Xoay điện thoại để xem hướng (cảm biến la bàn)</div>
    </div>
  `;
  const dirs = ['B', 'ĐB', 'Đ', 'ĐN', 'N', 'TN', 'T', 'TB'];
  const handler = e => {
    const a = e.webkitCompassHeading ?? (e.alpha != null ? (360 - e.alpha) : 0);
    const deg = Math.round(a) % 360;
    const d = dirs[Math.round(deg / 45) % 8];
    root.querySelector('#deg').textContent = `${deg}° ${d}`;
    root.querySelector('#arr').style.transform = `rotate(${-deg}deg)`;
  };
  window.addEventListener('deviceorientation', handler, true);
};

APPS.ruler = function(root) {
  let marks = '';
  for (let i = 0; i <= 10; i++) {
    marks += `<div style="height:28px;border-top:2px solid #38bdf8;position:relative;display:flex;align-items:flex-start"><span style="padding-left:8px;font-size:11px;color:#e2e8f0">${i} cm</span></div>`;
  }
  root.innerHTML = `
    <div class="muted center">Thước đo tương đối (vạch 1 cm) — kéo cửa sổ dài hơn để đo</div>
    <div style="background:#020617;border:1px solid #334155;border-radius:8px;padding:6px 0;max-height:300px;overflow:auto">${marks}</div>
  `;
};

APPS.qr_code = function(root) {
  root.innerHTML = `
    <input id="qt" placeholder="Nhập văn bản hoặc link..." value="https://github.com">
    <button class="btn btn-primary" id="gen">Tạo mã QR</button>
    <div class="card center" style="padding:14px;background:#fff">
      <img id="qi" style="max-width:190px;max-height:190px" alt="QR Code">
    </div>
    <div class="muted center">Lưu ý: hiển thị mã QR qua dịch vụ tạo ảnh nhẹ khi có mạng.</div>
  `;
  function make() {
    const v = encodeURIComponent(root.querySelector('#qt').value.trim() || 'FloatBox');
    root.querySelector('#qi').src = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${v}`;
  }
  root.querySelector('#gen').onclick = make;
  make();
};

APPS.password_gen = function(root) {
  root.innerHTML = `
    <div class="card mono center" id="pw" style="font-size:16px;color:#34d399;word-break:break-all;padding:12px">---</div>
    <div class="row"><span>Độ dài: <b id="ln">16</b></span><input type="range" id="rg" min="6" max="40" value="16" class="flex1"></div>
    <div class="grid2">
      <label class="card row"><input type="checkbox" id="c1" checked style="width:16px"> Chữ hoa</label>
      <label class="card row"><input type="checkbox" id="c2" checked style="width:16px"> Số</label>
      <label class="card row"><input type="checkbox" id="c3" checked style="width:16px"> Ký tự ĐB</label>
      <button class="btn btn-primary" id="gn">Tạo mới</button>
    </div>
    <button class="btn btn-green" id="cp">Sao chép mật khẩu</button>
  `;
  function gen() {
    let chars = 'abcdefghijklmnopqrstuvwxyz';
    if (root.querySelector('#c1').checked) chars += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (root.querySelector('#c2').checked) chars += '0123456789';
    if (root.querySelector('#c3').checked) chars += '!@#$%^&*()_-+=?';
    const len = parseInt(root.querySelector('#rg').value);
    root.querySelector('#ln').textContent = len;
    let out = '';
    for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
    root.querySelector('#pw').textContent = out;
  }
  root.querySelector('#rg').oninput = gen;
  root.querySelector('#gn').onclick = gen;
  root.querySelector('#cp').onclick = () => FB.copy(root.querySelector('#pw').textContent);
  gen();
};

APPS.emoji = function(root) {
  const list = '😀😂😍🥰😎🤩🥳🤔😭😡👍👎🙏🔥💯✨⭐❤️💙💚💜🎮💻🛠️⚡🚀📦🎵🎬📝🔒🌐⚠️✅❌🎲🐍💣🏆🎉☀️🌙'.split('');
  root.innerHTML = `<div class="muted center">Chạm để sao chép emoji</div><div id="eg" class="grid4"></div>`;
  const eg = root.querySelector('#eg');
  list.forEach(e => {
    const b = document.createElement('button');
    b.className = 'btn'; b.style.fontSize = '20px'; b.style.padding = '8px 0';
    b.textContent = e;
    b.onclick = () => { FB.copy(e); FB.vibrate(10); };
    eg.appendChild(b);
  });
};

APPS.dice_coin = function(root) {
  const faces = ['⚀','⚁','⚂','⚃','⚄','⚅'];
  root.innerHTML = `
    <div class="grid2">
      <div class="card center"><div id="dv" style="font-size:48px">⚄</div><button class="btn btn-primary" id="rd">Tung xúc sắc</button></div>
      <div class="card center"><div id="cv" style="font-size:42px;margin:6px 0">🪙</div><div id="ct" class="badge">Sấp / Ngửa</div><button class="btn btn-green" id="rc" style="margin-top:6px">Tung đồng xu</button></div>
    </div>
  `;
  root.querySelector('#rd').onclick = () => {
    FB.vibrate(25);
    const n = Math.floor(Math.random() * 6);
    root.querySelector('#dv').textContent = faces[n];
  };
  root.querySelector('#rc').onclick = () => {
    FB.vibrate(25);
    const h = Math.random() < 0.5;
    root.querySelector('#ct').textContent = h ? 'NGỬA (H)' : 'SẤP (T)';
  };
};

APPS.random_picker = function(root) {
  root.innerHTML = `
    <textarea id="op" rows="5" placeholder="Mỗi dòng 1 lựa chọn...">Ăn phở\nUống trà sữa\nChơi game\nNgủ một giấc\nHọc code</textarea>
    <button class="btn btn-primary" id="go">🎲 Chọn ngẫu nhiên</button>
    <div class="card center" id="rs" style="font-size:20px;font-weight:800;color:#facc15;min-height:48px">---</div>
  `;
  root.querySelector('#go').onclick = () => {
    const arr = root.querySelector('#op').value.split('\n').map(x => x.trim()).filter(Boolean);
    if (!arr.length) return;
    FB.vibrate(30);
    root.querySelector('#rs').textContent = arr[Math.floor(Math.random() * arr.length)];
  };
};

APPS.dev_tools = function(root) {
  root.innerHTML = `
    <textarea id="in" class="mono" rows="5" placeholder="Nhập JSON, Base64, URL hoặc text..."></textarea>
    <div class="grid3">
      <button class="btn btn-sm btn-primary" id="jf">JSON đẹp</button>
      <button class="btn btn-sm" id="b64e">Base64 +</button>
      <button class="btn btn-sm" id="b64d">Base64 -</button>
      <button class="btn btn-sm" id="ue">URL +</button>
      <button class="btn btn-sm" id="ud">URL -</button>
      <button class="btn btn-sm btn-green" id="uid">UUID</button>
    </div>
    <textarea id="out" class="mono" rows="5" placeholder="Kết quả..."></textarea>
    <button class="btn btn-sm" id="cp">Copy kết quả</button>
  `;
  const inp = root.querySelector('#in'), out = root.querySelector('#out');
  const run = fn => { try { out.value = fn(inp.value); } catch(e) { out.value = 'Lỗi: ' + e.message; } };
  root.querySelector('#jf').onclick = () => run(v => JSON.stringify(JSON.parse(v), null, 2));
  root.querySelector('#b64e').onclick = () => run(v => btoa(unescape(encodeURIComponent(v))));
  root.querySelector('#b64d').onclick = () => run(v => decodeURIComponent(escape(atob(v))));
  root.querySelector('#ue').onclick = () => run(encodeURIComponent);
  root.querySelector('#ud').onclick = () => run(decodeURIComponent);
  root.querySelector('#uid').onclick = () => {
    out.value = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  };
  root.querySelector('#cp').onclick = () => FB.copy(out.value);
};
