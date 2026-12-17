// ══ TERMUX PRO TERMINAL, CODE STUDIO PRO, AUTO CLICKER & HARDWARE (14 apps) ══

APPS.terminal = function(root) {
  let tab = 'shell';
  let sessions = [{ id: 1, name: 's1', log: "Welcome to FloatBox Termux Pro!\n\nType 'help' for built-in commands.\nWorking with tools:\n - Kho Tool: tải & cài script tiện ích\n - Lưu trữ: quản lý ~/scripts & ~/tools\n", cwd: FB.getHomeDir ? FB.getHomeDir() : '/' }];
  let activeSid = 1;
  let hist = loadJSON('term_hist', []);
  let hIdx = -1;
  let ctrlOn = false, altOn = false;

  const builtInTools = [
    { name: 'sysmon.sh', desc: 'Theo dõi RAM, CPU, Pin, Bộ nhớ', code: "#!/system/bin/sh\necho '=== SYSTEM MONITOR ==='\nuname -a\necho '--- RAM ---'\nhead -n 5 /proc/meminfo\necho '--- DISK ---'\ndf -h | head -n 6\necho '--- UPTIME ---'\nuptime 2>/dev/null || cat /proc/uptime" },
    { name: 'netinfo.sh', desc: 'Xem IP, DNS, giao diện mạng', code: "#!/system/bin/sh\necho '=== NETWORK INFO ==='\nip addr show 2>/dev/null || ifconfig 2>/dev/null\necho '--- ROUTE ---'\nip route 2>/dev/null" },
    { name: 'pkglist.sh', desc: 'Liệt kê app đã cài (user)', code: "#!/system/bin/sh\npm list packages -3 2>/dev/null || echo 'Không có quyền pm'" },
    { name: 'filehash.sh', desc: 'Tính MD5/SHA các tệp hiện tại', code: "#!/system/bin/sh\nfor f in *; do [ -f \"$f\" ] && (sha256sum \"$f\" 2>/dev/null || md5sum \"$f\" 2>/dev/null || ls -la \"$f\"); done" },
    { name: 'backup_notes.sh', desc: 'Sao lưu thư mục ~/scripts', code: "#!/system/bin/sh\nmkdir -p backups\ntar -czf backups/scripts_$(date +%s).tar.gz scripts 2>/dev/null && echo 'Backup OK!' || echo 'Chưa có thư mục scripts'" },
    { name: 'device_props.sh', desc: 'Xem thông số Android chi tiết', code: "#!/system/bin/sh\necho Model: $(getprop ro.product.model)\necho Brand: $(getprop ro.product.brand)\necho Android: $(getprop ro.build.version.release)\necho SDK: $(getprop ro.build.version.sdk)\necho ABI: $(getprop ro.product.cpu.abi)" }
  ];

  function cur() { return sessions.find(s => s.id === activeSid) || sessions[0]; }

  function runCmd(raw) {
    const t = (raw || '').trim();
    if (!t) return;
    const s = cur();
    hist.unshift(t);
    saveJSON('term_hist', hist.slice(0, 60));
    hIdx = -1;
    s.log += `\n~/floatbox $ ${t}\n`;

    if (t === 'clear') { s.log = ''; render(); return; }
    if (t === 'help') {
      s.log += "Lệnh nhanh: clear, help, ls, pwd, cd <dir>, uname -a, df -h, free -h, id, getprop, ip addr, ps\nChuyển tab 'Kho Tool' để cài sẵn script tiện ích hoặc tải tool từ URL.\n";
      render(); return;
    }
    try {
      const r = JSON.parse(FB.shell(t));
      if (r.cwd) s.cwd = r.cwd;
      if (r.output) s.log += r.output + '\n';
      if (r.code !== 0) s.log += `[exit ${r.code}]\n`;
    } catch (e) {
      s.log += `ERR: ${e.message}\n`;
    }
    render();
  }

  function render() {
    if (tab === 'shell') {
      const s = cur();
      root.style.background = '#000000';
      root.innerHTML = `
        <div class="row" style="gap:4px">
          <button class="btn btn-sm ${tab==='shell'?'btn-green':''}" id="t1">Shell</button>
          <button class="btn btn-sm" id="t2">Kho Tool</button>
          <button class="btn btn-sm" id="t3">Lưu trữ</button>
          <button class="btn btn-sm" id="t4">Gói/Env</button>
          <button class="btn btn-sm" id="ns" style="margin-left:auto">+</button>
        </div>
        <div class="row wrap" id="sbar" style="gap:3px"></div>
        <pre id="out" class="mono" style="flex:1;min-height:175px;max-height:290px;overflow:auto;background:#000000;color:#e5e7eb;margin:0;padding:8px;border:1px solid #1f2937;border-radius:6px;white-space:pre-wrap;word-break:break-word;line-height:1.35">${esc(s.log)}\n<span style="color:#22c55e">~/floatbox $</span> <span style="background:#e5e7eb;color:#000"> </span></pre>
        <div class="row" style="gap:4px">
          <input id="cmd" class="mono" style="background:#000;border-color:#374151;color:#22c55e" placeholder="$ nhập lệnh...">
          <button class="btn btn-green btn-sm" id="run">↵</button>
          <button class="btn btn-sm" id="cp">Copy</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(7,1fr);gap:2px;background:#050505;padding:3px;border-radius:6px" id="ek"></div>
      `;
      const out = root.querySelector('#out');
      out.scrollTop = out.scrollHeight;
      const inp = root.querySelector('#cmd');

      const sbar = root.querySelector('#sbar');
      sessions.forEach(ss => {
        const c = document.createElement('span');
        c.className = 'chip mono';
        c.style.background = ss.id === activeSid ? '#14532d' : '#111827';
        c.textContent = ss.name;
        c.onclick = () => { activeSid = ss.id; render(); };
        sbar.appendChild(c);
      });

      const keys = ['ESC','≡','CTRL','ALT','TAB','↑','↓','HOME','END','←','→','PGUP','PGDN','CLR'];
      const ek = root.querySelector('#ek');
      keys.forEach(k => {
        const b = document.createElement('button');
        b.textContent = k;
        b.style.cssText = `background:${(k==='CTRL'&&ctrlOn)||(k==='ALT'&&altOn)?'#16a34a':'#111827'};color:#fff;border:1px solid #1f2937;border-radius:4px;padding:5px 0;font-size:10px;font-weight:700`;
        b.onclick = () => {
          if (k === 'CTRL') { ctrlOn = !ctrlOn; render(); }
          else if (k === 'ALT') { altOn = !altOn; render(); }
          else if (k === '↑' && hist.length) { hIdx = Math.min(hist.length - 1, hIdx + 1); inp.value = hist[hIdx]; }
          else if (k === '↓') { hIdx = Math.max(-1, hIdx - 1); inp.value = hIdx >= 0 ? hist[hIdx] : ''; }
          else if (k === 'CLR') { s.log = ''; render(); }
          else if (k === 'TAB') { inp.value += '  '; inp.focus(); }
          else if (k === 'HOME') { inp.setSelectionRange(0, 0); inp.focus(); }
          else if (k === 'END') { inp.setSelectionRange(inp.value.length, inp.value.length); inp.focus(); }
          else if (k === 'PGUP') { out.scrollTop -= 120; }
          else if (k === 'PGDN') { out.scrollTop += 120; }
          else if (k === '≡') { runCmd('ls -la'); }
          else { inp.focus(); }
        };
        ek.appendChild(b);
      });

      root.querySelector('#ns').onclick = () => {
        const id = Date.now();
        sessions.push({ id, name: 's' + (sessions.length + 1), log: 'New session ready.\n', cwd: '/' });
        activeSid = id; render();
      };
      root.querySelector('#run').onclick = () => runCmd(inp.value);
      root.querySelector('#cp').onclick = () => FB.copy(s.log);
      inp.onkeydown = e => { if (e.key === 'Enter') runCmd(inp.value); };
    } else if (tab === 'tools') {
      root.style.background = '#0f172a';
      root.innerHTML = `
        <div class="row" style="gap:4px">
          <button class="btn btn-sm" id="t1">Shell</button>
          <button class="btn btn-sm btn-green" id="t2">Kho Tool</button>
          <button class="btn btn-sm" id="t3">Lưu trữ</button>
          <button class="btn btn-sm" id="t4">Gói/Env</button>
        </div>
        <div class="card col">
          <b>Tải tool từ URL về ~/tools/</b>
          <input id="tu" placeholder="https://raw.githubusercontent.com/.../tool.sh">
          <div class="row"><input id="tn" placeholder="Tên file (vd: scan.sh)"><button class="btn btn-primary btn-sm" id="dl">Tải về</button></div>
        </div>
        <div id="tl" class="col"></div>
      `;
      root.querySelector('#dl').onclick = () => {
        const u = root.querySelector('#tu').value.trim();
        const n = root.querySelector('#tn').value.trim() || 'tool.sh';
        if (!u) return FB.toast('Nhập URL trước');
        const r = JSON.parse(FB.downloadToolToStorage(u, n));
        FB.toast(r.ok ? `Đã tải ${n} (${r.size}B)` : r.error);
      };
      const tl = root.querySelector('#tl');
      builtInTools.forEach(tool => {
        const el = document.createElement('div');
        el.className = 'list-item';
        el.innerHTML = `<div class="flex1"><b>${esc(tool.name)}</b><div class="muted">${esc(tool.desc)}</div></div><button class="btn btn-sm btn-green">Cài & Chạy</button>`;
        el.querySelector('button').onclick = () => {
          const p = FB.saveShellScript(tool.name, tool.code);
          tab = 'shell';
          runCmd(p ? `sh "${p}"` : tool.code);
        };
        tl.appendChild(el);
      });
    } else if (tab === 'storage') {
      root.style.background = '#0f172a';
      let home = FB.getHomeDir ? FB.getHomeDir() : '';
      let data = { items: [] };
      try { data = JSON.parse(FB.listFiles(home)); } catch(e) {}
      root.innerHTML = `
        <div class="row" style="gap:4px">
          <button class="btn btn-sm" id="t1">Shell</button>
          <button class="btn btn-sm" id="t2">Kho Tool</button>
          <button class="btn btn-sm btn-green" id="t3">Lưu trữ</button>
          <button class="btn btn-sm" id="t4">Gói/Env</button>
        </div>
        <div class="card muted mono">${esc(home)}</div>
        <div id="fl" class="col"></div>
      `;
      const fl = root.querySelector('#fl');
      (data.items || []).forEach(f => {
        const el = document.createElement('div');
        el.className = 'list-item';
        el.innerHTML = `<span>${f.isDir?'📁':'📄'}</span><span class="flex1">${esc(f.name)}</span><button class="btn btn-sm btn-primary">${f.isDir?'ls':'Chạy'}</button>`;
        el.querySelector('button').onclick = () => {
          tab = 'shell';
          runCmd(f.isDir ? `ls -la "${f.path}"` : `sh "${f.path}"`);
        };
        fl.appendChild(el);
      });
    } else {
      root.style.background = '#0f172a';
      let bins = [];
      try { bins = JSON.parse(FB.listShellBinaries()); } catch(e) {}
      root.innerHTML = `
        <div class="row" style="gap:4px">
          <button class="btn btn-sm" id="t1">Shell</button>
          <button class="btn btn-sm" id="t2">Kho Tool</button>
          <button class="btn btn-sm" id="t3">Lưu trữ</button>
          <button class="btn btn-sm btn-green" id="t4">Gói/Env</button>
        </div>
        <div class="card"><b>Lệnh hệ thống sẵn có</b><div class="row wrap" style="margin-top:6px;gap:4px">
          ${bins.map(b => `<span class="badge" style="background:${b.ok?'rgba(34,197,94,0.2)':'rgba(239,68,68,0.18)'};color:${b.ok?'#4ade80':'#f87171'}">${b.ok?'✓':'✗'} ${b.name}</span>`).join('')}
        </div></div>
      `;
    }

    root.querySelector('#t1')?.addEventListener('click', () => { tab = 'shell'; render(); });
    root.querySelector('#t2')?.addEventListener('click', () => { tab = 'tools'; render(); });
    root.querySelector('#t3')?.addEventListener('click', () => { tab = 'storage'; render(); });
    root.querySelector('#t4')?.addEventListener('click', () => { tab = 'env'; render(); });
  }
  render();
};

APPS.auto_clicker = function(root) {
  function render() {
    const enabled = FB.isAccessibilityEnabled ? FB.isAccessibilityEnabled() : false;
    root.innerHTML = `
      <div class="card col">
        <div class="row"><b class="flex1">Auto Clicker (Đa điểm như app thật)</b><span class="badge" style="background:${enabled?'#14532d':'#7f1d1d'};color:#fff">${enabled?'ĐÃ BẬT':'CHƯA BẬT'}</span></div>
        ${!enabled ? '<button class="btn btn-primary" id="perm">1. Bật quyền Trợ năng cho FloatBox Pro</button>' : ''}
        <div class="grid2">
          <div><div class="muted">Khoảng cách (ms)</div><input id="ai" type="number" value="150"></div>
          <div><div class="muted">Số vòng (0 = vô hạn)</div><input id="ac" type="number" value="0"></div>
        </div>
        <button class="btn btn-green" id="openBar">🎯 Bật thanh điều khiển + vòng tròn kéo thả</button>
        <button class="btn btn-red" id="hideBar">⏹ Tắt & Xóa tất cả điểm</button>
        <div class="muted">• Kéo các vòng tròn <b>1, 2, 3...</b> đặt lên nút game/app.<br>• Bấm <b>+</b> thêm điểm, <b>−</b> bớt điểm, <b>▶</b> để tự động nhấn theo thứ tự!</div>
      </div>
    `;
    root.querySelector('#perm')?.addEventListener('click', () => FB.openAccessibilitySettings());
    root.querySelector('#openBar').onclick = () => {
      const iv = parseInt(root.querySelector('#ai').value) || 150;
      const rep = parseInt(root.querySelector('#ac').value) || 0;
      FB.showAutoClickBar(iv, rep);
      FB.toast('Đã mở thanh Auto Clicker nổi!');
    };
    root.querySelector('#hideBar').onclick = () => {
      FB.hideAutoClickBar();
      FB.toast('Đã tắt Auto Clicker');
    };
  }
  render();
};

APPS.code_studio = function(root) {
  const templates = {
    ui: `<!DOCTYPE html><html lang="vi"><head><meta charset="UTF-8"><style>body{margin:0;padding:12px;background:#0f172a;color:#fff;font-family:system-ui}button{background:#38bdf8;color:#0b1120;border:none;border-radius:8px;padding:8px 14px;font-weight:700}pre{background:#020617;padding:8px;border-radius:8px;color:#86efac;font-size:11px}</style></head><body><h3>⚡ App Tự Tạo</h3><button onclick="console.log('Clicked!');info()">Xem máy</button><pre id="o"></pre><script>function info(){document.getElementById('o').textContent=JSON.stringify(JSON.parse(FloatBox.getSystemInfo()),null,2)}<\/script></body></html>`,
    shell: `<!DOCTYPE html><html><body style="background:#000;color:#22c55e;font-family:monospace;padding:10px"><input id="c" value="df -h" style="width:70%;background:#111;color:#fff;border:1px solid #333;padding:5px"><button onclick="run()">Run</button><pre id="o"></pre><script>function run(){const r=JSON.parse(FloatBox.shell(document.getElementById('c').value));console.log('exit='+r.code);document.getElementById('o').textContent=r.output;}<\/script></body></html>`
  };
  root.innerHTML = `
    <div class="row">
      <input id="nm" placeholder="Tên chức năng..." value="App Tùy Chỉnh">
      <input id="ic" value="⚡" style="width:42px;text-align:center">
      <input id="cl" type="color" value="#38bdf8" style="width:36px;height:30px;padding:2px">
    </div>
    <div class="row wrap">
      <span class="chip" data-t="ui">Mẫu UI</span>
      <span class="chip" data-t="shell">Mẫu Shell</span>
      <span class="chip" id="pvBtn">▶ Xem trước</span>
      <span class="chip" id="expZip">📦 Xuất ZIP</span>
    </div>
    <textarea id="code" class="mono" rows="6">${esc(templates.ui)}</textarea>
    <iframe id="pv" style="width:100%;height:110px;border:1px solid #334155;border-radius:8px;background:#0f172a"></iframe>
    <pre id="con" class="mono card" style="margin:0;padding:5px;max-height:58px;overflow:auto;color:#facc15;font-size:10.5px">Console sẵn sàng.</pre>
    <div class="grid2">
      <button class="btn btn-primary btn-sm" id="save">💾 Lưu & Mở Nổi</button>
      <button class="btn btn-sm" id="cp">Copy Code</button>
    </div>
  `;
  const code = root.querySelector('#code'), pv = root.querySelector('#pv'), con = root.querySelector('#con');
  const hookConsole = () => {
    const inject = `<script>(function(){const o=console.log;console.log=function(){const m=[...arguments].join(' ');parent.postMessage({fbLog:m},'*');o&&o.apply(console,arguments);};window.onerror=function(msg){parent.postMessage({fbLog:'ERR: '+msg},'*');};})();<\/script>`;
    pv.srcdoc = inject + code.value;
  };
  window.addEventListener('message', e => { if (e.data && e.data.fbLog) { con.textContent += '\n> ' + e.data.fbLog; con.scrollTop = con.scrollHeight; } });
  root.querySelectorAll('[data-t]').forEach(c => c.onclick = () => { code.value = templates[c.dataset.t]; hookConsole(); });
  root.querySelector('#pvBtn').onclick = () => { con.textContent = 'Đang chạy preview...'; hookConsole(); };
  root.querySelector('#expZip').onclick = () => {
    const p = FB.exportPluginZip(root.querySelector('#nm').value.trim() || 'plugin', root.querySelector('#ic').value || '⚡', root.querySelector('#cl').value || '#38bdf8', code.value);
    FB.toast(p ? 'Đã xuất ZIP: ' + p : 'Lỗi xuất ZIP');
  };
  root.querySelector('#cp').onclick = () => FB.copy(code.value);
  root.querySelector('#save').onclick = () => {
    const name = root.querySelector('#nm').value.trim() || 'App Tự Tạo';
    const id = FB.saveCustomApplet('', name, root.querySelector('#ic').value.trim() || '⚡', root.querySelector('#cl').value || '#38bdf8', code.value);
    FB.toast('Đã lưu "' + name + '"!');
    FB.openApp('custom:' + id, name);
  };
  hookConsole();
};

APPS.plugin_mgr = function(root) {
  function render() {
    let list = [];
    try { list = JSON.parse(FB.listCustomApplets() || '[]'); } catch(e) {}
    root.innerHTML = `
      <div class="grid2">
        <button class="btn btn-primary" id="imp">📥 Nhập ZIP/APK/TXT/JS</button>
        <button class="btn btn-green" id="newc">🛠️ Code Studio</button>
      </div>
      <div class="muted">Hỗ trợ: <b>.zip</b>, <b>.apk</b>, <b>.txt/.md/.json</b>, <b>.html</b>, <b>.js</b>.</div>
      <div id="pl" class="col"></div>
    `;
    root.querySelector('#imp').onclick = () => FB.pickFile();
    root.querySelector('#newc').onclick = () => FB.openApp('code_studio', 'Code Studio');
    const pl = root.querySelector('#pl');
    if (!list.length) { pl.innerHTML = '<div class="card muted center">Chưa có plugin nào.</div>'; return; }
    list.forEach(a => {
      const el = document.createElement('div');
      el.className = 'list-item';
      el.innerHTML = `<span style="font-size:18px">${esc(a.icon)}</span><div class="flex1"><b>${esc(a.name)}</b><div class="muted">${esc(a.sourceType)}</div></div><button class="btn btn-sm btn-primary">Mở</button><button class="btn btn-sm btn-red">Xóa</button>`;
      el.querySelectorAll('button')[0].onclick = () => FB.openApp('custom:' + a.id, a.name);
      el.querySelectorAll('button')[1].onclick = () => { FB.deleteCustomApplet(a.id); render(); };
      pl.appendChild(el);
    });
  }
  render();
};

APPS.apk_inspector = function(root) {
  const info = loadJSON('last_apk_info', null);
  if (!info) {
    root.innerHTML = `<div class="card center col" style="padding:20px"><div style="font-size:34px">🛡️</div><b>Chưa chọn tệp APK</b><button class="btn btn-primary" id="pk" style="margin-top:8px">Chọn tệp APK</button></div>`;
    root.querySelector('#pk').onclick = () => FB.pickFile();
    return;
  }
  const perms = info.permissions || [];
  root.innerHTML = `
    <div class="card col">
      <div class="row"><b class="flex1" style="font-size:15px">${esc(info.appName)}</b><span class="badge">v${esc(info.versionName)}</span></div>
      <div class="muted mono">${esc(info.packageName)}</div>
      <div class="muted">Tệp: ${esc(info.fileName)} · ${(info.sizeBytes / 1048576).toFixed(2)} MB</div>
      <div class="grid2"><button class="btn btn-green" id="inst">📲 Cài đặt APK</button><button class="btn" id="pk">Chọn APK khác</button></div>
    </div>
    <div class="card"><b>Quyền (${perms.length})</b><div class="mono muted" style="max-height:130px;overflow:auto">${perms.map(p => esc(p.replace('android.permission.', ''))).join('<br>') || 'Không có'}</div></div>
  `;
  root.querySelector('#inst').onclick = () => FB.installApk(info.path);
  root.querySelector('#pk').onclick = () => FB.pickFile();
};

APPS.file_browser = function(root) {
  function load(path) {
    let data; try { data = JSON.parse(FB.listFiles(path || '')); } catch(e) { data = { cwd: '/', parent: '', items: [] }; }
    root.innerHTML = `<div class="row"><button class="btn btn-sm" id="up">⬆ Lên</button><span class="mono muted flex1" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(data.cwd)}</span><button class="btn btn-sm btn-primary" id="imp">Nhập</button></div><div id="fl" class="col"></div>`;
    root.querySelector('#up').onclick = () => { if (data.parent) load(data.parent); };
    root.querySelector('#imp').onclick = () => FB.pickFile();
    const fl = root.querySelector('#fl');
    (data.items || []).forEach(f => {
      const el = document.createElement('div');
      el.className = 'list-item'; el.style.cursor = 'pointer';
      el.innerHTML = `<span>${f.isDir?'📁':'📄'}</span><span class="flex1" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(f.name)}</span><span class="muted">${f.isDir?'':(f.size+'B')}</span>`;
      el.onclick = () => {
        if (f.isDir) load(f.path);
        else { saveJSON('last_imported_text', { fileName: f.name, content: FB.readFileText(f.path), size: f.size }); FB.openApp('text_editor', f.name); }
      };
      fl.appendChild(el);
    });
  }
  load('');
};

APPS.sys_info = function(root) {
  function refresh() {
    let s = {}; try { s = JSON.parse(FB.getSystemInfo()); } catch(e) {}
    root.innerHTML = `
      <div class="row"><b class="flex1">Thông tin thiết bị</b><button class="btn btn-sm btn-primary" id="rf">↻</button></div>
      <div class="grid2">
        <div class="card"><div class="muted">Thiết bị</div><b>${esc(s.model)}</b></div>
        <div class="card"><div class="muted">Hệ điều hành</div><b>${esc(s.android)}</b></div>
        <div class="card"><div class="muted">Pin</div><b>${s.batteryPct}% ${s.charging?'⚡':''} (${s.batteryTempC}°C)</b></div>
        <div class="card"><div class="muted">Mạng</div><b>${esc(s.network)}</b></div>
        <div class="card"><div class="muted">RAM trống</div><b>${s.ramFreeMB} / ${s.ramTotalMB} MB</b></div>
        <div class="card"><div class="muted">Bộ nhớ trống</div><b>${s.storageFreeGB} / ${s.storageTotalGB} GB</b></div>
      </div>
      <div class="card muted mono">Màn hình: ${esc(s.screen)}<br>ABI: ${esc(s.abi)}</div>
    `;
    root.querySelector('#rf').onclick = refresh;
  }
  refresh();
};

APPS.launcher = function(root) {
  let apps = []; try { apps = JSON.parse(FB.getInstalledApps() || '[]'); } catch(e) {}
  root.innerHTML = `<input id="q" placeholder="Tìm ứng dụng (${apps.length})..."><div id="al" class="col"></div>`;
  const al = root.querySelector('#al');
  function render(f) {
    const q = (f || '').toLowerCase(); al.innerHTML = '';
    apps.filter(a => a.name.toLowerCase().includes(q) || a.pkg.toLowerCase().includes(q)).slice(0, 60).forEach(a => {
      const el = document.createElement('div');
      el.className = 'list-item';
      el.innerHTML = `<div class="flex1"><b>${esc(a.name)}</b><div class="muted mono" style="font-size:10px">${esc(a.pkg)}</div></div><button class="btn btn-sm btn-primary">Mở</button>`;
      el.querySelector('button').onclick = () => FB.launchApp(a.pkg);
      al.appendChild(el);
    });
  }
  root.querySelector('#q').oninput = e => render(e.target.value);
  render('');
};

APPS.flashlight = function(root) {
  let on = FB.isTorchOn();
  function render() {
    root.innerHTML = `<div class="card center col" style="padding:26px"><div style="font-size:48px">${on?'🔦':'🌑'}</div><b>${on?'ĐÈN PIN ĐANG BẬT':'ĐÈN PIN ĐANG TẮT'}</b><button class="btn ${on?'btn-red':'btn-primary'}" id="tg" style="margin-top:8px;width:150px">${on?'TẮT ĐÈN':'BẬT ĐÈN'}</button></div>`;
    root.querySelector('#tg').onclick = () => { if (FB.setTorch(!on)) { on = !on; FB.vibrate(25); render(); } };
  }
  render();
};

APPS.volume = function(root) {
  let v = {}; try { v = JSON.parse(FB.getVolumes()); } catch(e) {}
  root.innerHTML = [['music','🎵 Media',v.music],['ring','📞 Chuông',v.ring],['alarm','⏰ Báo thức',v.alarm],['notification','🔔 Thông báo',v.notification]].map(([k,l,o]) => `
    <div class="card col"><div class="row"><b class="flex1">${l}</b><span class="badge" id="vl_${k}">${o?.current??0}/${o?.max??15}</span></div><input type="range" min="0" max="${o?.max??15}" value="${o?.current??0}" data-k="${k}"></div>
  `).join('');
  root.querySelectorAll('input[type=range]').forEach(r => r.oninput = () => {
    FB.setVolume(r.dataset.k, parseInt(r.value));
    root.querySelector('#vl_' + r.dataset.k).textContent = `${r.value}/${r.max}`;
  });
};

APPS.blue_filter = function(root) {
  let cfg = { enabled: false, alpha: 30, warmth: 70 };
  try { cfg = JSON.parse(FB.getBlueLightFilter()); } catch(e) {}
  root.innerHTML = `<div class="card col"><div class="row"><b class="flex1">Lọc ánh sáng xanh</b><button class="btn btn-sm ${cfg.enabled?'btn-green':'btn-red'}" id="tg">${cfg.enabled?'BẬT':'TẮT'}</button></div><div class="muted">Độ mờ: <b id="av">${cfg.alpha}%</b></div><input type="range" id="al" min="5" max="70" value="${cfg.alpha}"><div class="muted">Độ ấm: <b id="wv">${cfg.warmth}%</b></div><input type="range" id="wa" min="0" max="100" value="${cfg.warmth}"></div>`;
  const push = () => {
    cfg.alpha = parseInt(root.querySelector('#al').value);
    cfg.warmth = parseInt(root.querySelector('#wa').value);
    root.querySelector('#av').textContent = cfg.alpha + '%';
    root.querySelector('#wv').textContent = cfg.warmth + '%';
    FB.setBlueLightFilter(cfg.enabled, cfg.alpha, cfg.warmth);
  };
  root.querySelector('#tg').onclick = e => { cfg.enabled = !cfg.enabled; e.target.textContent = cfg.enabled?'BẬT':'TẮT'; e.target.className = 'btn btn-sm ' + (cfg.enabled?'btn-green':'btn-red'); push(); };
  root.querySelector('#al').oninput = push;
  root.querySelector('#wa').oninput = push;
};

APPS.dialer = function(root) {
  let num = '';
  root.innerHTML = `<div class="card mono center" id="dn" style="font-size:22px;color:#38bdf8">---</div><div class="grid3" id="kp"></div><div class="grid2"><button class="btn btn-green" id="call">📞 Gọi</button><button class="btn btn-red" id="del">⌫ Xóa</button></div>`;
  const kp = root.querySelector('#kp');
  ['1','2','3','4','5','6','7','8','9','*','0','#'].forEach(k => {
    const b = document.createElement('button'); b.className = 'btn'; b.style.fontSize = '18px'; b.textContent = k;
    b.onclick = () => { num += k; root.querySelector('#dn').textContent = num; FB.vibrate(10); }; kp.appendChild(b);
  });
  root.querySelector('#del').onclick = () => { num = num.slice(0, -1); root.querySelector('#dn').textContent = num || '---'; };
  root.querySelector('#call').onclick = () => { if (num) FB.dialNumber(num); };
};

APPS.contacts = function(root) {
  let res = { error: '', items: [] }; try { res = JSON.parse(FB.getContacts()); } catch(e) {}
  if (res.error === 'permission_denied') { root.innerHTML = '<div class="card muted center">Cấp quyền Danh bạ trong app chính để sử dụng.</div>'; return; }
  const items = res.items || [];
  root.innerHTML = `<input id="q" placeholder="Tìm liên hệ (${items.length})..."><div id="cl" class="col"></div>`;
  const cl = root.querySelector('#cl');
  function render(f) {
    const q = (f || '').toLowerCase(); cl.innerHTML = '';
    items.filter(c => c.name.toLowerCase().includes(q) || c.phone.includes(q)).slice(0, 50).forEach(c => {
      const el = document.createElement('div'); el.className = 'list-item';
      el.innerHTML = `<div class="flex1"><b>${esc(c.name)}</b><div class="muted">${esc(c.phone)}</div></div><button class="btn btn-sm btn-green">Gọi</button>`;
      el.querySelector('button').onclick = () => FB.dialNumber(c.phone); cl.appendChild(el);
    });
  }
  root.querySelector('#q').oninput = e => render(e.target.value); render('');
};

APPS.settings = function(root) {
  let s = { autoDockSec: 10, bubbleSizeDp: 44, windowAlpha: 0.97 };
  try { s = JSON.parse(FB.getSettings()); } catch(e) {}
  root.innerHTML = `
    <div class="card col">
      <b>Tùy chỉnh Bong bóng & Cửa sổ</b>
      <div class="muted">Tự động nép góc sau: <b id="dv">${s.autoDockSec===0?'Tắt':s.autoDockSec+'s'}</b></div>
      <input type="range" id="dk" min="0" max="30" value="${s.autoDockSec}">
      <div class="muted">Cỡ bong bóng: <b id="bv">${s.bubbleSizeDp} dp</b></div>
      <input type="range" id="bs" min="32" max="60" value="${s.bubbleSizeDp}">
      <div class="muted">Độ rõ cửa sổ: <b id="ov">${Math.round(s.windowAlpha*100)}%</b></div>
      <input type="range" id="op" min="45" max="100" value="${Math.round(s.windowAlpha*100)}">
      <button class="btn btn-primary" id="sv">Áp dụng ngay</button>
    </div>
  `;
  const upd = () => {
    const dk = parseInt(root.querySelector('#dk').value);
    root.querySelector('#dv').textContent = dk === 0 ? 'Tắt' : dk + 's';
    root.querySelector('#bv').textContent = root.querySelector('#bs').value + ' dp';
    root.querySelector('#ov').textContent = root.querySelector('#op').value + '%';
  };
  ['#dk','#bs','#op'].forEach(sel => root.querySelector(sel).oninput = upd);
  root.querySelector('#sv').onclick = () => {
    FB.updateSettings(parseInt(root.querySelector('#dk').value), parseInt(root.querySelector('#bs').value), parseInt(root.querySelector('#op').value)/100, false);
    FB.toast('Đã lưu cài đặt!');
  };
};
