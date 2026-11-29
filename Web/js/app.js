/* app.js —— KSWEB 式结构：服务器 / 工具 / 日志 / 设置 */
(function (global) {
  'use strict';

  const el = (id) => document.getElementById(id);
  const TEXT_EXT = ['html', 'htm', 'php', 'css', 'js', 'mjs', 'json', 'txt', 'md', 'xml',
    'svg', 'yml', 'yaml', 'ini', 'conf', 'sql', 'htaccess', 'env', 'log', 'cnf'];
  const HOST_JSON = 'host.json';
  const MYSQL_DIR = 'mysql/data';
  const MYSQL_BAK = 'mysql/backup';
  const MYSQL_CNF = 'mysql/my.cnf';
  const PHP_DIR = 'php82';
  const PHP_CNF = 'php82/php.ini';
  const PHP_LOG = 'php82/error.log';
  const DEFAULT_MYSQL_CNF =
    '# MYSQL 配置\n[mysqld]\nport=3306\ndatadir=mysql/data\ncharacter-set-server=utf8mb4\n' +
    'collation-server=utf8mb4_unicode_ci\nskip-name-resolve=1\nmax_connections=50\n\n' +
    '[client]\ndefault-character-set=utf8mb4\n';
  const DEFAULT_PHP_INI =
    '; PHP 8.2 配置\n[PHP]\nengine = On\nmemory_limit = 128M\nupload_max_filesize = 64M\n' +
    'post_max_size = 64M\nmax_execution_time = 30\ndisplay_errors = Off\nlog_errors = On\n' +
    'error_log = php82/error.log\ndate.timezone = Asia/Shanghai\ndefault_charset = UTF-8\n\n' +
    '[opcache]\nopcache.enable = 1\n';
  const DEFAULT_HOST_CFG = { name: '', index: ['index.html', 'index.htm'], list: true, log: true };
  const TPL = {
    html: '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>新页面</title>\n</head>\n<body>\n  <h1>Hello</h1>\n</body>\n</html>\n',
    php: '<?php\necho "hello";\n',
    css: '/* style.css */\nbody { margin: 0; font-family: system-ui; }\n',
    js: "// main.js\nconsole.log('hello');\n",
    sql: '-- new.sql\nCREATE TABLE IF NOT EXISTS demo (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  name TEXT\n);\n',
    txt: '',
  };

  const TABS = ['servers', 'tools', 'logs', 'settings'];  const VIEW_IDS = {
    auth: 'viewAuth',
    servers: 'viewServers', tools: 'viewTools', logs: 'viewLogs', settings: 'viewSettings',
    files: 'viewFiles', edit: 'viewEdit', mysql: 'viewMysql', ftpCfg: 'viewFtpCfg', hostForm: 'viewHostForm',
    api: 'viewApi', drive: 'viewDrive',
  };

  const App = {
    authMode: 'login',
    cwd: '',
    editing: '',
    editingSrc: 'saf',
    modalOk: null,
    serverOn: false,
    serverOnAt: 0,
    ftpOn: false,
    view: 'auth',
    mysqlCount: 0,
    mysqlBackups: 0,
    logTab: 'access',
    syncLogs: [],
    backView: 'tools',

    /* ================= 初始化 ================= */
    async init() {
      this.bindEvents();
      Store.load();
      this.applyTheme();

      const wc = await Bridge.init();
      if (!wc) {
        this.degraded = true;
        el('authHint').innerHTML = '原生桥未就绪：<b>登录 / 公网仍可用</b>（走网页请求），'
          + '但目录选择、文件同步不可用。<br>请在 WebCatX App 内打开；若已在 App 内，点这里重试。';
        el('authHint').onclick = () => this.retryBridge();
        this.log('原生桥未就绪（已启用降级模式）');
      } else {
        try { wc.statusBar && wc.statusBar.setAdaptive(true); } catch (e) { /* ignore */ }
      }

      Lan.onState = () => this.renderServers();
      this.bindSyncHooks();

      el('aboutVer').textContent = 'v' + (App.VERSION || '1.0');

      el('ftpPortLabel').textContent = '端口 ' + (Store.data.ftpPort || 21);
      el('setFtpPortVal').textContent = String(Store.data.ftpPort || 21);
      el('ftpUser').value = Store.data.ftpUser || 'admin';
      if (!Store.data.ftpPass) Store.save({ ftpPass: this.randPass() });
      el('ftpPass').value = Store.data.ftpPass;

      const d = Store.data;
      if (d.handle) FS.setHandle(this.restoreHandle(d.handle));

      if (!d.token) { this.showView('auth'); this.renderServers(); return; }

      this.serverOn = !!(d.serverOn && d.handle);
      if (this.serverOn) {
        await Sync.start(d.token);
        this.startKeepAlive();
      }
      // 开机自启：公网
      if (d.autostart) {
        if (!this.serverOn && d.handle) { this.serverOn = true; Store.save({ serverOn: true }); await Sync.start(d.token); this.startKeepAlive(); }
      }
      this.showView('servers');
      this.countMysql();
      this.syncDnsInfo();
    },

    VERSION: '1.0',
    degraded: false,

    /** 重试检测原生桥 */
    async retryBridge() {
      this.toast('正在重新检测原生桥…');
      const wc = await Bridge.retry(8000);
      if (wc) {
        this.degraded = false;
        el('authHint').innerHTML = '原生桥已就绪 ✔';
        el('authHint').onclick = null;
        try { wc.statusBar && wc.statusBar.setAdaptive(true); } catch (e) { /* ignore */ }
        this.toast('原生桥已就绪');
        if (Store.data.handle) FS.setHandle(this.restoreHandle(Store.data.handle));
        this.renderServers();
      } else {
        this.toast('仍未检测到原生桥，请确认在 WebCatX App 内运行');
      }
    },

    restoreHandle(h) {
      if (h && typeof h === 'object' && h.handle) return h.handle;
      if (typeof h === 'string') {
        try { const j = JSON.parse(h); return j.handle || j; } catch (e) { return h; }
      }
      return h;
    },

    pathOfHandle(h) {
      const raw = typeof h === 'string' ? h : (h && (h.uri || h.path || h.handle)) || '';
      if (!raw) return '未选择';
      const s = String(raw);
      if (s.charAt(0) === '/') return s;
      const m = /tree\/([^/]+)/.exec(s);
      const part = m ? decodeURIComponent(m[1]) : '';
      if (!part) return s;
      const i = part.indexOf(':');
      if (i < 0) return part;
      const vol = part.slice(0, i), rel = part.slice(i + 1);
      if (vol === 'primary') return '/storage/emulated/0/' + rel;
      if (vol === 'home') return '/storage/emulated/0/Documents/' + rel;
      if (vol === 'downloads') return '/storage/emulated/0/Download/' + rel;
      return vol + ':' + rel;
    },

    bindSyncHooks() {
      Sync.onLog = (t) => { this.log(t); this.addSyncLog(t); };
      Sync.onState = () => this.renderServers();
      Sync.onUrl = () => this.renderServers();
      Sync.onExpired = () => {
        Store.save({ token: '' });
        this.serverOn = false;
        this.toast('登录已失效，请重新登录');
        this.renderServers();
        this.showView('auth');
      };
    },

    /* ================= 事件 ================= */
    bindEvents() {
      document.querySelectorAll('.tab[data-tab]').forEach((b) => {
        b.addEventListener('click', () => {
          document.querySelectorAll('.tab[data-tab]').forEach(x => x.classList.remove('active'));
          b.classList.add('active');
          this.authMode = b.dataset.tab;
          el('btnAuth').textContent = this.authMode === 'login' ? '登录' : '注册';
        });
      });
      el('btnAuth').addEventListener('click', () => this.doAuth());

      document.querySelectorAll('.tabbar button').forEach((b) => {
        b.addEventListener('click', () => this.showView(b.dataset.go));
      });

      /* 服务器页（⏻ 按钮 + 行点击进菜单） */
      el('btnNginxToggle').addEventListener('click', () => this.setServer(!this.serverOn));
      el('btnPhpToggle').addEventListener('click', () => this.setPhpExec(!Sync.dyn));
      el('btnMysqlOpen').addEventListener('click', () => this.openMysql());
      el('btnFtpToggle').addEventListener('click', () => this.setFtp(!this.ftpOn));
      el('btnPublicToggle').addEventListener('click', () => this.togglePublic());
      el('btnDnsOpen').addEventListener('click', () => this.toggleDns());
      el('btnDriveBack').addEventListener('click', () => this.showView('servers'));
      el('btnDriveRefresh').addEventListener('click', () => this.renderDriveList());
      el('btnDriveCopyUrl').addEventListener('click', () => this.copyText(this.curDriveUrl(), '网盘地址已复制'));
      el('btnDriveNavUp').addEventListener('click', () => { this.driveDir = ''; this.renderDriveList(); });
      el('drivePicker').addEventListener('change', (e) => this.switchDrive(e.target.value));
      el('driveViewerClose').addEventListener('click', () => this.closeDriveViewer());
      el('rowWan').addEventListener('click', () => this.togglePublic());

      ['rowNginx', 'rowPhp', 'rowMysql', 'rowFtp', 'rowTunnel', 'rowDns'].forEach((id) => {
        el(id).addEventListener('click', (e) => {
          if (e.target.closest('.pw')) return;
          this.openSvcSheet(id.replace('row', '').toLowerCase());
        });
      });

      /* 服务操作菜单 */
      el('svcCancel').addEventListener('click', () => el('svcSheet').classList.add('hidden'));
      el('svcSheet').addEventListener('click', (e) => { if (e.target === el('svcSheet')) el('svcSheet').classList.add('hidden'); });
      el('svcPrimary').addEventListener('click', () => { const f = this._svcP; el('svcSheet').classList.add('hidden'); if (f) f(); });
      el('svcConfig').addEventListener('click', () => { const f = this._svcC; el('svcSheet').classList.add('hidden'); if (f) f(); });
      el('svcLog').addEventListener('click', () => { const f = this._svcL; el('svcSheet').classList.add('hidden'); if (f) f(); });
      el('svcExtra').addEventListener('click', () => { const f = this._svcE; el('svcSheet').classList.add('hidden'); if (f) f(); });

      /* 工具页 */
      el('toolFiles').addEventListener('click', () => { this.cwd = ''; this.backView = 'tools'; this.showView('files'); this.renderList(); });
      el('toolWebFs').addEventListener('click', () => this.openWebFs());
      el('toolDnsDrive').addEventListener('click', () => this.openDns());
      el('toolApi').addEventListener('click', () => this.openApiPage());
      el('btnApiBack').addEventListener('click', () => this.showView('tools'));
      el('btnApiReset').addEventListener('click', () => this.resetApiKey());
      el('btnApiCopyKey').addEventListener('click', () => this.copyText(this.apiKey || '', 'Key 已复制'));
      el('btnApiCopyAll').addEventListener('click', () => this.copyApiAll());
      el('btnApiCopyRead').addEventListener('click', () => this.copyText(el('codeRead').textContent, '读取代码已复制'));
      el('btnApiCopyWrite').addEventListener('click', () => this.copyText(el('codeWrite').textContent, '写入代码已复制'));
      el('toolSiteDir').addEventListener('click', () => this.changeDir());
      el('toolHostCfg').addEventListener('click', () => this.openHostForm());
      el('toolSql').addEventListener('click', () => this.newSqlFile());
      el('toolMysqlCfg').addEventListener('click', () => this.openMysqlConfig());
      el('toolBackup').addEventListener('click', () => this.backupMysql());
      el('toolPing').addEventListener('click', () => this.doPing());
      el('toolDns').addEventListener('click', () => this.doCheck());
      el('toolLan').addEventListener('click', () => this.doLanCheck());
      el('toolTutorial').addEventListener('click', () => this.openTutorial());
      el('toolTutorialCopy').addEventListener('click', () => this.copyTutorial());
      el('toolPhpCfg').addEventListener('click', () => this.openPhpConfig());
      el('toolPhpLog').addEventListener('click', () => this.openPhpLog());

      /* 日志页 */
      document.querySelectorAll('.segbar button').forEach((b) => {
        b.addEventListener('click', () => {
          document.querySelectorAll('.segbar button').forEach(x => x.classList.remove('on'));
          b.classList.add('on');
          this.openLogs(b.dataset.log);
        });
      });
      el('btnLogRefresh').addEventListener('click', () => this.openLogs(this.logTab));
      el('btnLogClear').addEventListener('click', () => this.clearLogs());

      /* 设置页 */
      el('setSiteDir').addEventListener('click', () => this.changeDir());
      el('setFtpPort').addEventListener('click', () => this.editFtpPort());
      el('setAutostart').addEventListener('click', () => this.togglePref('autostart'));
      el('setWake').addEventListener('click', () => this.togglePref('wake'));
      el('setTheme').addEventListener('click', () => this.toggleTheme());
      el('setAccount').addEventListener('click', () => {
        if (!Store.data.token) { this.showView('auth'); return; }
        if (confirm('当前账号：' + (Store.data.username || '-') + '\n\n要重新登录吗？（会退出当前账号）')) this.doLogout();
      });
      el('setLogout').addEventListener('click', () => this.doLogout());
      el('setAbout').addEventListener('click', () => this.toast('DNS 服务器 v1.0 · 手机同步 + 服务器执行'));
      el('setCheck').addEventListener('click', () => this.doCheck());

      /* 文件管理 */
      el('btnFilesBack').addEventListener('click', () => this.showView(this.backView));
      el('btnRefresh').addEventListener('click', () => this.renderList());
      el('btnUp').addEventListener('click', () => this.goUp());
      el('btnNewFile').addEventListener('click', () => this.newFile());
      el('btnNewDir').addEventListener('click', () => this.newDir());
      el('btnPullDown').addEventListener('click', () => this.pullFromServer());

      /* 编辑器 */
      el('btnEditBack').addEventListener('click', () => this.closeEditor());
      el('btnEditSave').addEventListener('click', () => this.saveFile());

      /* MYSQL */
      el('btnMysqlBack').addEventListener('click', () => this.showView('servers'));
      el('btnMysqlNew').addEventListener('click', () => this.newSqlFile());

      /* FTP 账号 */
      el('btnFtpBack').addEventListener('click', () => this.showView('servers'));
      el('btnFtpSave').addEventListener('click', () => this.saveFtpAuth());
      el('btnFtpGen').addEventListener('click', () => this.genFtpPass());

      /* NGINX 配置 */
      el('btnHostBack').addEventListener('click', () => this.showView('servers'));
      el('btnHostSave').addEventListener('click', () => this.saveHostForm());
      el('btnHostJson').addEventListener('click', () => this.openHostConfig());

      /* 弹窗 */
      el('modalCancel').addEventListener('click', () => this.closeModal());
      el('modalOk').addEventListener('click', () => {
        const fn = this.modalOk;
        const v = el('modalInput').value.trim();
        this.closeModal();
        if (fn) fn(v);
      });
      el('modalTpl').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tpl]');
        if (!b) return;
        const tpl = b.dataset.tpl;
        const cur = el('modalInput').value.trim();
        const base = cur.replace(/\.(html?|php|css|js|txt|sql)$/i, '') || 'index';
        el('modalInput').value = base + '.' + tpl;
      });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden || !this.serverOn) return;
        Sync.hbNow();
        Sync.tickNow();
      });
    },

    /* ================= 登录 ================= */
    async doAuth() {
      const u = el('inUser').value.trim();
      const p = el('inPass').value;
      if (!u || !p) return this.toast('请输入账号和密码');
      const btn = el('btnAuth');
      btn.disabled = true; btn.textContent = '请稍候…';
      try {
        const r = this.authMode === 'login' ? await API.login(u, p) : await API.register(u, p);
        await Sync.reset();
        Store.save({ token: r.token, username: r.username, url: r.url, handle: null, serverOn: false });
        this.serverOn = false;
        this.toast(this.authMode === 'login' ? '登录成功' : '注册成功');
        this.showView('servers');
        this.renderServers();
        if (!Store.data.handle) setTimeout(() => this.changeDir(), 350);
      } catch (e) {
        this.toast(e.message);
        el('authHint').textContent = e.message;
      } finally {
        btn.disabled = false;
        btn.textContent = this.authMode === 'login' ? '登录' : '注册';
      }
    },

    async doLogout() {
      if (!confirm('退出后公网地址立即失效（服务器镜像清空），确定吗？')) return;
      try { if (Store.data.token) await API.logout(Store.data.token); } catch (e) { /* ignore */ }
      await Sync.reset();
      await Lan.stop();
      try { window.webcat && window.webcat.service && await window.webcat.service.stop(); } catch (e) { /* ignore */ }
      const keep = { ftpPort: Store.data.ftpPort, ftpUser: Store.data.ftpUser, ftpPass: Store.data.ftpPass, theme: Store.data.theme, autostart: Store.data.autostart, wake: Store.data.wake };
      Store.clear();
      Store.save(keep);
      this.serverOn = false;
      this.ftpOn = false;
      this.toast('已退出');
      this.showView('auth');
      this.renderServers();
    },

    /* ================= 服务开关 ================= */
    /** 公网总开关：未登录 → 去登录；已登录 → 开/关 */
    togglePublic() {
      if (!Store.data.token) {
        this.toast('开启公网需要先登录账号');
        this.showView('auth');
        return;
      }
      if (!Store.data.handle) {
        this.toast('请先选择站点根目录');
        this.changeDir();
        return;
      }
      this.setServer(!this.serverOn);
    },

    async setServer(on) {
      if (on) {
        if (!Store.data.token) { this.toast('开启公网前请先登录账号'); this.showView('auth'); return; }
        if (!Store.data.handle) { this.toast('请先选择站点根目录'); this.changeDir(); return; }
        this.serverOn = true;
        this.serverOnAt = Date.now();
        Store.save({ serverOn: true });
        // 与 DNS 网盘互斥：开公网时停掉网盘同步，并清空中转缓存
        if (DriveSync.running) {
          DriveSync.stop();
          API.call('driveOffline', { token: Store.data.token }).catch(() => {});
          this.toast('已暂停 DNS 网盘同步并清空中转缓存');
        }
        this.renderServers();                 // 先刷界面
        try {
          await Sync.start(Store.data.token);
          await this.startKeepAlive();
          Sync.hbNow(); Sync.tickNow();
          this.toast('Nginx 已启动（公网同步中）');
        } catch (e) {
          this.log('启动异常：' + (e.message || e));
        }
      } else {
        // 关闭：先改状态刷界面，通知服务器放后台（避免网络慢时按钮像"关不掉"）
        this.serverOn = false;
        Store.save({ serverOn: false });
        Sync.stop();
        this.renderServers();
        this.toast('Nginx 已停止，公网地址失效');

        const token = Store.data.token;
        (async () => {
          try { window.webcat && window.webcat.service && await window.webcat.service.stop(); } catch (e) { /* ignore */ }
          if (!token) return;
          try { await API.call('offline', { token }); }
          catch (e) { this.log('通知服务器下线失败（本地已关闭）：' + (e.message || e)); }
        })();
      }
      this.renderServers();
    },

    async startKeepAlive() {
      try {
        if (window.webcat && window.webcat.service) {
          await window.webcat.service.start({ title: 'DNS 服务器运行中', body: '公网地址在线，请勿清理后台' });
        }
      } catch (e) { this.log('保活服务未启用（打包勾选「前台服务」）'); }
    },

    async setPhpExec(on) {
      if (!Store.data.token) { this.toast('请先登录'); this.showView('auth'); return; }
      if (!Sync.canDyn) { this.toast('只有站长账号可以开启动态执行'); return; }
      try {
        const r = await API.call('phpExec', { token: Store.data.token, on: on ? 1 : 0 });
        Sync.dyn = !!r.dyn;
        this.toast(Sync.dyn ? 'PHP 动态执行已开启' : 'PHP 已切回源码模式');
      } catch (e) { this.toast('操作失败：' + (e.message || e)); }
      this.renderServers();
      await this.renderPhpBadge();
    },

    /* ================= 局域网通道（FTP 行） ================= */
    randPass() {
      const s = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      let out = '';
      for (let i = 0; i < 8; i++) out += s.charAt(Math.floor(Math.random() * s.length));
      return out;
    },

    async setFtp(on) {
      if (on) {
        const user = el('ftpUser').value.trim() || 'admin';
        const pass = el('ftpPass').value.trim() || this.randPass();
        el('ftpUser').value = user;
        el('ftpPass').value = pass;
        Store.save({ ftpUser: user, ftpPass: pass });

        try {
          await Lan.start(Store.data.ftpPort || 21, pass);
          this.ftpOn = true;
          Store.save({ ftpPort: Lan.port });
          el('ftpPortLabel').textContent = '端口 ' + Lan.port;
          el('setFtpPortVal').textContent = String(Lan.port);
          el('ftpAddr').value = Lan.addr || '—';
          this.toast('FTP 已启动：' + Lan.addr);
        } catch (e) {
          this.ftpOn = false;
          const detail = e.detail || e.message || '未知错误';
          this.log('FTP 启动失败：' + detail.replace(/\n/g, '；'));
          this.toast('FTP 启动失败：' + (detail.split('\n')[0] || ''));
          const hint = el('ftpHint');
          if (hint) hint.textContent = '启动失败详情：\n' + detail;
          this.showView('ftpCfg');
          el('ftpAddr').value = '启动失败';
        }
      } else {
        this.ftpOn = false;
        this.renderServers();
        this.toast('FTP 已停止');
        try { await Lan.stop(); } catch (e) { /* ignore */ }
        el('ftpAddr').value = '0.0.0.0';
        const hint = el('ftpHint');
        if (hint) hint.textContent = '局域网 WebSocket 通道（非标准 FTP 协议）；21 端口若被系统拒绝会自动回落到 2121。';
      }
      this.renderServers();
    },

    editFtpPort() {
      this.openModal('FTP 端口（默认 21）', String(Store.data.ftpPort || 21), async (v) => {
        let p = parseInt(v, 10);
        if (!p || p < 1 || p > 65535) return this.toast('端口无效');
        Store.save({ ftpPort: p });
        el('ftpPortLabel').textContent = '端口 ' + p;
        el('setFtpPortVal').textContent = String(p);
        if (this.ftpOn) await this.setFtp(true);
        this.toast('端口已设为 ' + p);
      }, false, true);
    },

    saveFtpAuth() {
      const user = el('ftpUser').value.trim() || 'admin';
      const pass = el('ftpPass').value.trim() || this.randPass();
      el('ftpUser').value = user;
      el('ftpPass').value = pass;
      Store.save({ ftpUser: user, ftpPass: pass });
      this.toast('账号已保存：' + user + ' / ' + pass);
      if (this.ftpOn) this.setFtp(true);
      this.renderServers();
    },

    genFtpPass() {
      const pass = this.randPass();
      el('ftpPass').value = pass;
      Store.save({ ftpPass: pass });
      this.toast('新密码：' + pass);
      if (this.ftpOn) this.setFtp(true);
    },

    /* ================= 服务菜单（KSWEB 式：点服务行弹出） ================= */
    openSvcSheet(which) {
      const logged = !!Store.data.token;
      const defs = {
        nginx: {
          title: 'Nginx',
          primary: this.serverOn ? '停止' : '启动',
          primaryFn: () => this.setServer(!this.serverOn),
          config: '配置', configFn: () => this.openHostForm(),
          log: '访问日志', logFn: () => this.openLogs('access'),
        },
        php: {
          title: 'PHP 8.2',
          primary: Sync.dyn ? '关闭动态执行' : '开启动态执行',
          primaryFn: () => this.setPhpExec(!Sync.dyn),
          config: 'php.ini', configFn: () => this.openPhpConfig(),
          log: '错误日志', logFn: () => this.openLogs('php'),
        },
        mysql: {
          title: 'MySQL',
          primary: '管理数据', primaryFn: () => this.openMysql(),
          config: 'my.cnf', configFn: () => this.openMysqlConfig(),
          log: '立即备份', logFn: () => this.backupMysql(),
        },
        ftp: {
          title: 'FTP',
          primary: this.ftpOn ? '停止' : '启动',
          primaryFn: () => this.setFtp(!this.ftpOn),
          config: '账号', configFn: () => this.showView('ftpCfg'),
          log: '端口设置', logFn: () => this.editFtpPort(),
        },
        tunnel: {
          title: '公网 · 隧道镜像',
          primary: !logged ? '登录账号' : (this.serverOn ? '关闭公网' : '开启公网'),
          primaryFn: () => this.togglePublic(),
          config: '复制地址', configFn: () => this.copyUrl(),
          log: '浏览器打开', logFn: () => this.openUrl(),
        },
        dns: {
          title: 'DNS 网盘',
          primary: DriveSync.running ? '关闭网盘' : '开启网盘',
          primaryFn: () => this.toggleDns(),
          config: '浏览网盘（本机）', configFn: () => this.openDriveBrowser(),
          extra: '挂载其他网盘', extraFn: () => this.mountDrive(),
          log: '管理挂载', logFn: () => this.manageDrives(),
        },
      };
      const d = defs[which];
      if (!d) return;
      el('svcTitle').textContent = d.title;
      el('svcPrimary').textContent = d.primary;
      el('svcConfig').textContent = d.config;
      el('svcLog').textContent = d.log;
      this._svcP = d.primaryFn; this._svcC = d.configFn; this._svcL = d.logFn;
      // 额外的第 4 项（仅部分服务有）
      const extra = el('svcExtra');
      if (d.extra) {
        extra.classList.remove('hidden');
        extra.textContent = d.extra;
        this._svcE = d.extraFn;
      } else {
        extra.classList.add('hidden');
        this._svcE = null;
      }
      el('svcSheet').classList.remove('hidden');
    },

    /* ================= 渲染：服务器页 ================= */
    renderServers() {
      const logged = !!Store.data.token;
      const online = this.serverOn && Sync.online;

      el('tbState').textContent = !this.serverOn ? '已停止' : (online ? '运行中' : '连接中');
      el('tbState').className = 'tb-state ' + (!this.serverOn ? 'off' : (online ? 'on' : ''));

      el('ipLan').textContent = (this.ftpOn && Lan.addresses.length) ? Lan.addresses[0] : '0.0.0.0';
      el('ipWan').textContent = !logged ? '未登录'
        : (!this.serverOn ? '未启动' : (online && Store.data.url ? Store.data.url : '连接中…'));
      el('netType').textContent = this.netText();
      el('statFiles').textContent = String(Sync.fileCount || 0);
      el('statLocal').textContent = String(Sync.localCount || 0);

      // Nginx
      let nginxSt = '已停止', nginxCls = 'off';
      if (this.serverOn) {
        if (online) { nginxSt = '运行中'; nginxCls = 'on'; }
        else if (Sync.lastError) { nginxSt = '连接失败：' + this.shortErr(Sync.lastError); nginxCls = 'err'; }
        else if (this.serverOnAt && Date.now() - this.serverOnAt > 15000) { nginxSt = '连接失败（点 ⏻ 重试）'; nginxCls = 'err'; }
        else { nginxSt = '连接中…'; nginxCls = 'off'; }
      }
      this.setSt('stateNginx', nginxSt, nginxCls);
      el('btnNginxToggle').className = 'pw' + (this.serverOn ? ' on' : '');

      // PHP
      this.setSt('statePhp', Sync.dyn ? '动态执行已开启' : '仅输出源码', Sync.dyn ? 'on' : 'off');
      el('btnPhpToggle').className = 'pw' + (Sync.dyn ? ' on' : '');

      // MySQL
      this.setSt('stateMysql', (this.mysqlCount || 0) + ' 个文件 · ' + (this.mysqlBackups || 0) + ' 个备份',
        (this.mysqlCount || 0) > 0 ? 'on' : 'off');

      // FTP（局域网 WS 通道）
      let ftpSt, ftpCls;
      if (this.ftpOn) { ftpSt = '运行中 · ' + (Lan.addr || ''); ftpCls = 'on'; }
      else if (Lan.lastError) { ftpSt = '启动失败（点开看原因）'; ftpCls = 'err'; }
      else { ftpSt = '已停止'; ftpCls = 'off'; }
      this.setSt('stateFtp', ftpSt, ftpCls);
      el('btnFtpToggle').className = 'pw' + (this.ftpOn ? ' on' : '');
      el('ftpPortLabel').textContent = '端口 ' + (Store.data.ftpPort || 21);

      // 公网（隧道）
      let pSt, pCls;
      if (!logged) { pSt = '离线 · 未登录'; pCls = 'off'; }
      else if (!this.serverOn) { pSt = '未开启 · 点右侧开关'; pCls = 'off'; }
      else if (online) { pSt = '在线 · ' + (Store.data.username || ''); pCls = 'on'; }
      else if (Sync.lastError) { pSt = '连接失败：' + this.shortErr(Sync.lastError); pCls = 'err'; }
      else { pSt = '连接中…'; pCls = 'off'; }
      this.setSt('stateTunnel', pSt, pCls);
      el('btnPublicToggle').className = 'pw' + (logged && this.serverOn && online ? ' on' : '');

      // DNS 网盘
      let dnsSt, dnsCls;
      if (!logged) { dnsSt = '未登录'; dnsCls = 'off'; }
      else if (!Store.data.driveSlug) { dnsSt = '未创建 · 点右侧设置密码'; dnsCls = 'off'; }
      else if (DriveSync.running) {
        dnsSt = '运行中 · ' + (Store.data.driveUrl || '');
        dnsCls = 'on';
      } else if (DriveSync.lastError) {
        dnsSt = '已关闭 · 上次错误：' + this.shortErr(DriveSync.lastError);
        dnsCls = 'err';
      } else {
        dnsSt = '已关闭 · ' + (Store.data.driveUrl || '');
        dnsCls = 'off';
      }
      this.setSt('stateDns', dnsSt, dnsCls);
      el('btnDnsOpen').className = 'pw' + (DriveSync.running ? ' on' : '');

      // 镜像到工具页 / 设置页
      const sitePath = Store.data.handle ? this.pathOfHandle(this.restoreHandle(Store.data.handle)) : '未选择';
      el('toolSitePath').textContent = sitePath;
      el('setSitePath').textContent = sitePath;
      el('setAccountVal').textContent = logged ? (Store.data.username || '已登录') : '未登录';
      const av = el('accountAvatar');
      if (av) {
        const u = Store.data.username || '';
        av.textContent = u ? u.charAt(0).toUpperCase() : '?';
        av.style.background = logged ? 'var(--acc)' : 'var(--surface2)';
        av.style.color = logged ? '#fff' : 'var(--dim)';
      }
      el('setAutostartVal').textContent = Store.data.autostart ? '开' : '关';
      el('setWakeVal').textContent = Store.data.wake ? '开' : '关';
      el('setThemeVal').textContent = (Store.data.theme !== 'light') ? '开' : '关';
      el('setFtpPortVal').textContent = String(Store.data.ftpPort || 21);

      // FTP 账号页
      el('ftpAddr').value = this.ftpOn ? (Lan.addr || '—') : '0.0.0.0';
    },

    setSt(id, text, cls) {
      const n = el(id);
      if (!n) return;
      n.textContent = text;
      n.className = 'sr-st ' + (cls || '');
    },

    /** 错误信息压缩成一行（状态行放得下） */
    shortErr(msg) {
      const s = String(msg || '').replace(/\s+/g, ' ').trim();
      if (/解析失败|Unable to resolve/i.test(s)) return '域名解析失败';
      if (/超时|timeout/i.test(s)) return '请求超时';
      if (/登录已失效|登录已过期|401/.test(s)) return '登录失效';
      if (/原生桥/.test(s)) return '原生桥未就绪';
      if (/HTTP/i.test(s)) return s.slice(0, 40);
      return s.slice(0, 40);
    },

    netText() {
      try {
        const n = window.webcat && window.webcat.sys && window.webcat.sys.network();
        if (!n || n.ok === false) return '未知';
        if (!n.online) return '无网络';
        if (n.type === 'wifi') return 'WiFi';
        if (n.type === 'mobile') return '移动网络';
        return '已连接';
      } catch (e) { return '未知'; }
    },

    /* ================= 偏好设置 ================= */
    togglePref(key) {
      const on = !Store.data[key];
      Store.save({ [key]: on });
      if (key === 'wake') {
        try { window.webcat && window.webcat.screen && window.webcat.screen.keepOn(on); } catch (e) { /* ignore */ }
        this.toast(on ? '已开启屏幕常亮' : '已关闭屏幕常亮');
      } else if (key === 'autostart') {
        this.toast(on ? '下次启动自动开启 NGINX 与 FTP' : '已关闭开机自启');
      }
      this.renderServers();
    },

    toggleTheme() {
      const next = (Store.data.theme === 'light') ? 'dark' : 'light';
      Store.save({ theme: next });
      this.applyTheme();
      this.renderServers();
    },

    applyTheme() {
      document.documentElement.setAttribute('data-theme', Store.data.theme === 'light' ? 'light' : 'dark');
    },

    /* ================= NGINX 配置 ================= */
    async readHostCfg() {
      try {
        if (!(await FS.exists(HOST_JSON))) return Object.assign({}, DEFAULT_HOST_CFG);
        const txt = await FS.readText(HOST_JSON);
        return Object.assign({}, DEFAULT_HOST_CFG, JSON.parse(txt || '{}'));
      } catch (e) { return Object.assign({}, DEFAULT_HOST_CFG); }
    },

    async openHostForm() {
      if (!this.ensureDirReady()) return;
      const cfg = await this.readHostCfg();
      el('hName').value = cfg.name || '';
      el('hIndex').value = Array.isArray(cfg.index) ? cfg.index.join(',') : (cfg.index || '');
      el('hList').checked = !!cfg.list;
      el('hLog').checked = !!cfg.log;
      this.showView('hostForm');
    },

    async saveHostForm() {
      const cfg = {
        name: el('hName').value.trim(),
        index: el('hIndex').value.split(',').map(s => s.trim()).filter(Boolean),
        list: el('hList').checked,
        log: el('hLog').checked,
      };
      if (!cfg.index.length) cfg.index = ['index.html'];
      try {
        await FS.writeText(HOST_JSON, JSON.stringify(cfg, null, 2));
        this.toast('NGINX 配置已保存');
        this.showView('servers');
        if (this.serverOn) setTimeout(() => Sync.tickNow(), 400);
      } catch (e) { this.toast('保存失败：' + e.message); }
    },

    async openHostConfig() {
      if (!this.ensureDirReady()) return;
      if (!(await FS.exists(HOST_JSON))) {
        await FS.writeText(HOST_JSON, JSON.stringify(DEFAULT_HOST_CFG, null, 2));
      }
      this.openFile(HOST_JSON, 'saf');
    },

    ensureDirReady() {
      if (!Store.data.handle) {
        this.toast('请先选择站点根目录');
        this.changeDir();
        return false;
      }
      return true;
    },

    /* ================= PHP / MYSQL 配置 ================= */
    async initPhp() {
      try {
        await FSP.ensureDir(PHP_DIR);
        if (!(await FSP.exists(PHP_CNF))) await FSP.writeText(PHP_CNF, DEFAULT_PHP_INI);
        if (!(await FSP.exists(PHP_LOG))) await FSP.writeText(PHP_LOG, '');
      } catch (e) { this.log('PHP 目录初始化失败：' + e.message); }
    },
    async openPhpConfig() { await this.initPhp(); this.openFile(PHP_CNF, 'fs'); },
    async openPhpLog() { await this.initPhp(); this.openFile(PHP_LOG, 'fs'); },

    async renderPhpBadge() {
      try { await this.initPhp(); } catch (e) { /* ignore */ }
    },

    async initMysql() {
      try {
        await FSP.ensureDir(MYSQL_DIR);
        await FSP.ensureDir(MYSQL_BAK);
        if (!(await FSP.exists(MYSQL_CNF))) await FSP.writeText(MYSQL_CNF, DEFAULT_MYSQL_CNF);
      } catch (e) { this.log('数据库目录初始化失败：' + e.message); }
    },

    async countMysql() {
      try {
        await this.initMysql();
        const files = (await FSP.list(MYSQL_DIR)).filter(f => !f.isDir);
        const baks = (await FSP.list(MYSQL_BAK)).filter(f => /\.zip$/i.test(f.name));
        this.mysqlCount = files.length;
        this.mysqlBackups = baks.length;
        this.renderServers();
      } catch (e) { /* ignore */ }
    },

    async openMysql() {
      this.showView('mysql');
      await this.renderMysql();
    },

    async renderMysql() {
      try {
        await this.initMysql();
        const files = (await FSP.list(MYSQL_DIR)).filter(f => !f.isDir);
        const baks = (await FSP.list(MYSQL_BAK)).filter(f => /\.zip$/i.test(f.name));
        this.mysqlCount = files.length;
        this.mysqlBackups = baks.length;
        el('mysqlDir').textContent = MYSQL_DIR;
        el('mysqlCount').textContent = String(files.length);
        el('mysqlBackups').textContent = String(baks.length);

        const ul = el('mysqlList');
        ul.innerHTML = '';
        if (!files.length) ul.innerHTML = '<li><span class="f-meta">还没有数据文件，点右上「新建」</span></li>';
        files.sort((a, b) => a.name.localeCompare(b.name)).forEach((f) => {
          ul.appendChild(this.mysqlRow(f, MYSQL_DIR + '/' + f.name, 'db'));
        });
        baks.sort((a, b) => b.name.localeCompare(a.name)).forEach((f) => {
          ul.appendChild(this.mysqlRow(f, MYSQL_BAK + '/' + f.name, 'zip'));
        });
        this.renderServers();
      } catch (e) {
        this.log('MYSQL 读取失败：' + e.message);
      }
    },

    /** 一行数据/备份（带删除按钮） */
    mysqlRow(f, path, kind) {
      const li = document.createElement('li');
      li.innerHTML = '<svg class="svg" style="opacity:.8"><use href="#i-' + (kind === 'zip' ? 'box' : 'db') + '"/></svg>'
        + '<div class="f-main"><div class="f-name"></div><div class="f-meta">' + this.sizeText(f.size) + '</div></div>'
        + '<button class="del-btn"><svg class="svg"><use href="#i-trash"/></svg></button>';
      li.querySelector('.f-name').textContent = f.name;
      li.addEventListener('click', (e) => {
        if (e.target.closest('.del-btn')) return;
        if (kind === 'zip') return this.toast('备份文件不支持编辑');
        if (/\.(sql|db|sqlite|sqlite3|txt|json|cnf)$/i.test(f.name)) this.openFile(path, 'fs');
        else this.toast('该类型不支持编辑');
      });
      li.querySelector('.del-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        this.delMysqlFile(path, f.name);
      });
      return li;
    },

    async delMysqlFile(path, name) {
      if (!confirm('删除「' + name + '」？\n删除后无法恢复')) return;
      const ok = await FSP.remove(path);
      if (ok) {
        this.toast('已删除 ' + name);
        await this.renderMysql();
        this.countMysql();
      } else {
        this.toast('删除失败（文件可能不存在）');
      }
    },

    async openMysqlConfig() {
      await this.initMysql();
      this.openFile(MYSQL_CNF, 'fs');
    },

    newSqlFile() {
      this.openModal('新建 SQL / 数据库文件', 'db1.sql', (v) => {
        if (!v) return;
        const name = /\.[a-z0-9]+$/i.test(v) ? v : v + '.sql';
        const p = MYSQL_DIR + '/' + name;
        const init = /\.sql$/i.test(name) ? TPL.sql : '';
        FSP.writeText(p, init)
          .then(() => { this.toast('已创建 ' + name); this.openFile(p, 'fs'); this.countMysql(); })
          .catch((e) => this.toast('创建失败：' + e.message));
      }, false, true);
    },

    async backupMysql() {
      try {
        await this.initMysql();
        const d = new Date();
        const p2 = (n) => (n < 10 ? '0' + n : '' + n);
        const name = 'backup-' + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate())
          + '-' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds()) + '.zip';
        this.toast('正在备份…');
        const r = await FSP.zip(MYSQL_DIR, MYSQL_BAK + '/' + name);
        this.toast('已备份：' + name + (r && r.size ? '（' + this.sizeText(r.size) + '）' : ''));
        this.countMysql();
      } catch (e) { this.toast('备份失败：' + e.message); }
    },

    /* ================= 日志 ================= */
    async openLogs(tab) {
      this.logTab = tab || 'access';
      document.querySelectorAll('.segbar button').forEach((b) => b.classList.toggle('on', b.dataset.log === this.logTab));
      this.showView('logs');
      await this.refreshLogs();
    },

    async refreshLogs() {
      const box = el('logView');
      box.textContent = '加载中…';
      try {
        if (this.logTab === 'access') {
          const r = await API.log(Store.data.token, 300);
          const lines = r.lines || [];
          box.textContent = lines.length ? lines.slice().reverse().join('\n') : '暂无访问记录';
        } else if (this.logTab === 'sync') {
          box.textContent = this.syncLogs.length ? this.syncLogs.join('\n') : '暂无同步记录';
        } else {
          await this.initPhp();
          const t = await FSP.readText(PHP_LOG);
          box.textContent = (t && t.trim()) ? t.trim() : '暂无 PHP 错误记录';
        }
      } catch (e) {
        box.textContent = '读取失败：' + e.message;
      }
    },

    async clearLogs() {
      try {
        if (this.logTab === 'access') {
          if (!Store.data.token) return this.toast('请先登录');
          await API.clearLog(Store.data.token);
          el('logView').textContent = '暂无访问记录';
        } else if (this.logTab === 'sync') {
          this.syncLogs = [];
          el('logView').textContent = '暂无同步记录';
        } else {
          await this.initPhp();
          await FSP.writeText(PHP_LOG, '');
          el('logView').textContent = '暂无 PHP 错误记录';
        }
        this.toast('已清空');
      } catch (e) { this.toast('清空失败：' + e.message); }
    },

    addSyncLog(msg) {
      const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      this.syncLogs.unshift('[' + t + '] ' + msg);
      if (this.syncLogs.length > 200) this.syncLogs.pop();
      if (this.view === 'logs' && this.logTab === 'sync') el('logView').textContent = this.syncLogs.join('\n');
    },

    /* ================= 教程 / 外部页面 ================= */
    TUTORIAL: 'https://pp5.xuu8t6.cn/top/txt/',
    TUTORIAL_TXT: 'https://pp5.xuu8t6.cn/top/txt/ai.txt',
    WEB_FS: 'https://pp5.xuu8t6.cn/top/fs/',

    /** 网页文件管理器（电脑浏览器上传/下载手机站点文件） */
    openWebFs() {
      try {
        window.webcat.browser.open(this.WEB_FS);
        this.toast('已打开网页文件管理器，用同一账号登录即可');
      } catch (e) {
        this.toast(this.WEB_FS);
      }
    },

    /* ================= phpMyAdmin ================= */
    PMA: 'https://pp5.xuu8t6.cn/top/pma/',

    /* ================= DNS 网盘（按需加载） ================= */
    DNS_BASE: 'https://pp5.xuu8t6.cn/dns/',
    DRIVE_DIR: 'dnszxcv',

    async openDns() {
      if (!Store.data.token) { this.toast('请先登录站点账号'); this.showView('auth'); return; }
      if (!Store.data.driveSlug) { return this.openDnsSetup(); }
      const url = Store.data.driveUrl || (this.DNS_BASE + Store.data.driveSlug + '/');
      try {
        window.webcat.browser.open(url);
        this.toast('网盘地址：' + url);
      } catch (e) {
        this.toast(url);
      }
    },

    /** 设置网盘密码（账号 = 站点账号）并准备 dnsmk 目录 */
    async openDnsSetup() {
      if (!Store.data.token) { this.toast('请先登录站点账号'); this.showView('auth'); return; }
      if (!Store.data.handle) { this.toast('请先选择站点目录'); this.changeDir(); return; }
      const acct = Store.data.username || 'user';
      const pass = prompt(
        '网盘账号：' + acct + '\n\n设置网盘访问密码（至少 4 位）\n文件请放到站点目录的 dnsmk/ 文件夹',
        ''
      );
      if (!pass) return;
      if (String(pass).length < 4) return this.toast('密码至少 4 位');
      try {
        this.toast('正在创建网盘…');
        const r = await API.call('driveSetup', { token: Store.data.token, user: acct, pass: String(pass) });
        Store.save({ driveSlug: r.slug, driveUrl: r.url, driveUser: r.user });
        await this.ensureDriveDir();
        this.startDriveSync();
        this.renderServers();
        // 明确把完整地址给用户（新用户最需要这个）
        alert('网盘已创建\n\n'
          + '地址：' + r.url + '\n'
          + '账号：' + r.user + '\n'
          + '密码：你刚才设置的密码\n\n'
          + '把这个地址发给家人/朋友即可访问（需要输入上面的账号密码）。\n'
          + '文件请放在手机的 ' + this.DRIVE_DIR + '/ 文件夹里。');
        this.copyText(r.url, '网盘地址已复制');
      } catch (e) {
        this.toast('设置失败：' + (e.message || e));
      }
    },

    /** 确保站点目录下存在 dnszxcv/（用「能否列出内容」判断，不依赖 stat） */
    async ensureDriveDir() {
      const name = this.DRIVE_DIR;
      if (!FS.handle) { this.toast('请先选择站点目录'); return false; }

      // 1) 能列出内容 → 已经是可用的文件夹
      try {
        await FS.list(name);
        return true;
      } catch (e) { /* 不存在 or 是普通文件 */ }

      // 2) 尝试创建（已存在同名文件时会失败）
      try { await FS.mkdir(name); } catch (e) { /* 忽略，下面复核 */ }

      // 3) 复核
      try {
        await FS.list(name);
        this.log('已准备好文件夹 ' + name);
        return true;
      } catch (e) {
        this.toast('无法使用文件夹 ' + name + '：请确认手机里已建好该文件夹（若是同名文件请先删除）');
        return false;
      }
    },

    /** 网盘总开关：开 / 关（⏻ 按钮） */
    async toggleDns() {
      if (!Store.data.token) { this.toast('请先登录站点账号'); this.showView('auth'); return; }
      if (!Store.data.driveSlug) { return this.openDnsSetup(); }

      // 已开启 → 关闭（并清空服务器中转缓存）
      if (DriveSync.running) {
        DriveSync.stop();
        try { await API.call('driveOffline', { token: Store.data.token }); } catch (e) { /* ignore */ }
        this.toast('网盘已关闭，中转缓存已清除');
        this.renderServers();
        return;
      }
      // 未开启 → 开启
      const ok = await this.startDriveSync();
      if (ok) {
        this.toast('网盘已开启：' + (Store.data.driveUrl || ''));
      }
      this.renderServers();
    },

    /** 写入自检：确认 dnszxcv 真的可写（不可写时立即提示，不等到下发时才失败） */
    async verifyDriveWritable() {
      const probe = this.DRIVE_DIR + '/.wc_probe.txt';
      try {
        await FS.writeText(probe, 'ok');
        await FS.remove(probe);
        return true;
      } catch (e) {
        this.toast('dnszxcv 不可写入：' + (e.message || e) + '（请检查该文件夹的授权）');
        return false;
      }
    },

    startDriveSync() {
      if (!Store.data.token || !FS.handle) {
        this.toast('请先登录并选择站点目录');
        return Promise.resolve(false);
      }
      DriveSync.onLog = (m) => this.log('[网盘] ' + m);
      DriveSync.onState = () => this.renderServers();

      // 先确保 dnszxcv 是文件夹（同名的错误文件会被自动清掉），再做写入自检
      return this.ensureDriveDir()
        .then((ok) => {
          if (!ok) return false;
          return this.verifyDriveWritable();
        })
        .then((writable) => {
          if (!writable) return false;
          // 与公网互斥：先关掉公网，避免两边抢带宽
          const p = this.serverOn ? this.setServer(false) : Promise.resolve();
          return p.then(() => {
            try { DriveSync.start(Store.data.token); return true; }
            catch (e) { this.toast('网盘启动失败：' + (e.message || e)); return false; }
          });
        })
        .catch((e) => {
          this.toast('网盘启动失败：' + (e.message || e));
          return false;
        });
    },

    /** 重置网盘路径（旧地址立即失效） */
    async resetDnsSlug() {
      if (!Store.data.token) return this.toast('请先登录');
      if (!Store.data.driveSlug) return this.toast('还没创建网盘');
      if (!confirm('重置后旧网盘地址立即失效，确定吗？')) return;
      try {
        const r = await API.call('driveNewSlug', { token: Store.data.token });
        Store.save({ driveSlug: r.slug, driveUrl: r.url });
        this.toast('新地址：' + r.url);
        this.renderServers();
      } catch (e) { this.toast('重置失败：' + (e.message || e)); }
    },

    /** 同步服务器上已有的网盘配置（换手机/重装后） */
    async syncDnsInfo() {
      if (!Store.data.token) return;
      try {
        const r = await API.call('driveInfo', { token: Store.data.token });
        if (r.enabled) {
          Store.save({ driveSlug: r.slug, driveUrl: r.url, driveUser: r.user });
          this.renderServers();
          if (FS.handle) { await this.ensureDriveDir(); this.startDriveSync(); }
        }
      } catch (e) { /* ignore */ }
    },

    /** 清空服务器上的中转缓存（手机里的文件不受影响） */
    async clearDriveCache() {
      if (!Store.data.token) return this.toast('请先登录');
      if (!confirm('清空服务器中转缓存？\n（手机 dnszxcv 里的文件不受影响，只是服务器上不再保留副本）')) return;
      try {
        await API.call('driveClearCache', { token: Store.data.token });
        this.toast('服务器中转缓存已清空');
        this.log('中转缓存已清空');
        if (this.view === 'drive') this.renderDriveList();
      } catch (e) {
        this.toast('清空失败：' + (e.message || e));
      }
    },

    openSvcSheetDnsResult(url) {
      this.copyText(url, '网盘地址已复制：' + url);
    },

    /* ---------- 多网盘 ---------- */
    /** 当前挂载列表：[{slug,user,url,pass,dtoken,self}] */
    drives() {
      const list = Array.isArray(Store.data.drives) ? Store.data.drives.slice() : [];
      // 自己的网盘始终在第一位
      if (Store.data.driveSlug) {
        const has = list.some((d) => d.slug === Store.data.driveSlug);
        if (!has) {
          list.unshift({
            slug: Store.data.driveSlug,
            user: Store.data.driveUser || Store.data.username || '',
            url: Store.data.driveUrl || (this.DNS_BASE + Store.data.driveSlug + '/'),
            self: true,
          });
        }
      }
      return list;
    },

    curDrive() {
      const list = this.drives();
      const slug = Store.data.driveActive || (list[0] && list[0].slug) || '';
      return list.filter((d) => d.slug === slug)[0] || list[0] || null;
    },

    curDriveUrl() {
      const d = this.curDrive();
      return d ? d.url : '';
    },

    renderDrivePicker() {
      const sel = el('drivePicker');
      const list = this.drives();
      const cur = this.curDrive();
      sel.innerHTML = '';
      if (!list.length) {
        const o = document.createElement('option');
        o.textContent = '（还没有网盘）';
        sel.appendChild(o);
        return;
      }
      list.forEach((d) => {
        const o = document.createElement('option');
        o.value = d.slug;
        o.textContent = (d.self ? '本机网盘' : '远程 · ' + d.slug) + '  ' + (d.user || '');
        if (cur && cur.slug === d.slug) o.selected = true;
        sel.appendChild(o);
      });
    },

    async switchDrive(slug) {
      if (!slug) return;
      Store.save({ driveActive: slug });
      this.driveDir = '';
      await this.renderDriveList();
      try { DriveSync.tickNow(); } catch (e) { /* ignore */ }
    },

    /** 挂载另一台手机的网盘（输入地址/短码 + 账号 + 密码） */
    async mountDrive() {
      if (!Store.data.token) { this.toast('请先登录站点账号'); return; }
      const input = prompt('输入对方网盘的地址或短码\n例如：https://pp5.xuu8t6.cn/dns/g4nqqmkyvz/ 或 g4nqqmkyvz', '');
      if (!input) return;
      const m = /([a-z0-9]{6,64})\/?\s*$/.exec(String(input).trim().toLowerCase());
      const slug = m ? m[1] : '';
      if (!slug) return this.toast('地址/短码格式不对');
      if (this.drives().some((d) => d.slug === slug)) return this.toast('这个网盘已经挂载了');

      const user = prompt('对方的网盘账号', '');
      if (!user) return;
      const pass = prompt('对方的网盘密码', '');
      if (!pass) return;

      try {
        this.toast('正在连接对方网盘…');
        const r = await API.call('driveLogin', { slug, user: user.trim(), pass: String(pass) });
        const list = this.drives();
        list.push({
          slug, user: user.trim(), pass: String(pass),
          url: this.DNS_BASE + slug + '/', dtoken: r.dtoken || '', self: false,
        });
        Store.save({ drives: list, driveActive: slug });
        this.renderDrivePicker();
        this.driveDir = '';
        await this.renderDriveList();
        this.toast('已挂载：' + slug);
      } catch (e) {
        this.toast('挂载失败：' + (e.message || e));
      }
    },

    /** 管理挂载（移除） */
    async manageDrives() {
      const list = this.drives();
      const remote = list.filter((d) => !d.self);
      if (!remote.length) return this.toast('还没有挂载其他网盘');
      const lines = remote.map((d, i) => (i + 1) + '. ' + d.slug + '（' + (d.user || '') + '）').join('\n');
      const n = prompt('已挂载的网盘：\n' + lines + '\n\n输入序号断开，0 取消', '0');
      const idx = parseInt(n, 10);
      if (!idx || idx < 1 || idx > remote.length) return;
      const target = remote[idx - 1];
      const next = list.filter((d) => d.slug !== target.slug);
      const active = Store.data.driveActive === target.slug ? (next[0] && next[0].slug) || '' : Store.data.driveActive;
      Store.save({ drives: next, driveActive: active });
      this.renderDrivePicker();
      this.driveDir = '';
      await this.renderDriveList();
      this.toast('已断开：' + target.slug);
    },

    /** 当前网盘的登录票据（自己用站点 token，别人的用 dtoken） */
    driveAuth(d) {
      if (d && !d.self && d.dtoken) return { dtoken: d.dtoken };
      return { token: Store.data.token };
    },

    /* ---------- App 内浏览网盘 ---------- */
    driveDir: '',
    driveItems: [],

    async openDriveBrowser() {
      if (!Store.data.token) { this.toast('请先登录站点账号'); this.showView('auth'); return; }
      if (!Store.data.driveSlug && !(Store.data.drives || []).length) { return this.openDnsSetup(); }
      this.driveDir = '';
      this.renderDrivePicker();
      this.showView('drive');
      await this.renderDriveList();
      try { DriveSync.tickNow(); } catch (e) { /* ignore */ }
    },

    /** 当前网盘的文件直链（远程网盘用 dtoken） */
    driveFileUrl(rel) {
      const d = this.curDrive();
      const auth = this.driveAuth(d);
      const q = auth.dtoken
        ? 'dtoken=' + encodeURIComponent(auth.dtoken)
        : 'token=' + encodeURIComponent(auth.token);
      return 'https://pp5.xuu8t6.cn/top/api.php?ac=driveFile&' + q + '&path=' + encodeURIComponent(rel);
    },

    /** 当前网盘的 API 调用 */
    driveApi(ac, data) {
      const d = this.curDrive();
      return API.call(ac, Object.assign({}, this.driveAuth(d), data || {}));
    },

    async renderDriveList() {
      const ul = el('driveList');
      const d = this.curDrive();
      el('drivePath').textContent = '/' + (this.driveDir || '');
      el('driveUrlText').textContent = d ? d.url : '（未创建）';
      el('driveState').textContent = '读取中…';
      ul.innerHTML = '<li><span class="f-meta">加载中…</span></li>';
      try {
        const r = await this.driveApi('driveList');
        this.driveItems = r.files || [];
        const map = {};
        (r.files || []).forEach((f) => {
          const p = f.path;
          if (this.driveDir && p.indexOf(this.driveDir + '/') !== 0) return;
          const rest = this.driveDir ? p.slice(this.driveDir.length + 1) : p;
          const i = rest.indexOf('/');
          if (i < 0) map[rest] = { dir: false, size: f.size, path: p, cached: f.cached };
          else map[rest.slice(0, i)] = { dir: true, path: (this.driveDir ? this.driveDir + '/' : '') + rest.slice(0, i) };
        });

        const names = Object.keys(map).sort((a, b) => {
          if (map[a].dir !== map[b].dir) return map[a].dir ? -1 : 1;
          return a.localeCompare(b);
        });

        el('driveState').textContent = names.length + ' 项';
        ul.innerHTML = '';
        if (!names.length) { ul.innerHTML = '<li><span class="f-meta">空目录（把文件放进手机 dnszxcv/ 文件夹）</span></li>'; return; }

        names.forEach((name) => {
          const info = map[name];
          const li = document.createElement('li');
          li.innerHTML = '<svg class="svg f-ico"><use href="#' + (info.dir ? 'i-folder' : this.iconOf(name)) + '"/></svg>'
            + '<div class="f-main"><div class="f-name"></div><div class="f-meta">'
            + (info.dir ? '文件夹' : this.sizeText(info.size) + (info.cached ? '' : ' · 需加载'))
            + '</div></div>';
          li.querySelector('.f-name').textContent = name;
          li.addEventListener('click', () => {
            if (info.dir) { this.driveDir = info.path; this.renderDriveList(); }
            else this.openDriveItem(name, info.path, !!info.cached);
          });
          ul.appendChild(li);
        });
      } catch (e) {
        el('driveState').textContent = '读取失败';
        ul.innerHTML = '<li><span class="f-meta">' + (e.message || '读取失败') + '</span></li>';
      }
    },

    async openDriveItem(name, rel, cached) {
      const kind = this.kindOfName(name);
      if (!cached) {
        this.toast('正在从手机加载…');
        try {
          await API.call('driveWant', { token: Store.data.token, path: rel });
        } catch (e) { /* ignore */ }
        for (let i = 0; i < 20; i++) {
          await new Promise((r2) => setTimeout(r2, 1200));
          try {
            const r = await API.call('driveList', { token: Store.data.token });
            const hit = (r.files || []).filter((f) => f.path === rel && f.cached)[0];
            if (hit) { cached = true; break; }
          } catch (e) { /* ignore */ }
        }
        if (!cached) { this.toast('加载超时，请确认 App 在线'); return; }
        this.renderDriveList();
      }

      const url = this.driveFileUrl(rel);

      if (kind === 'image') {
        this.openDriveViewer('image', name, url);
        return;
      }
      if (kind === 'text') {
        this.openDriveViewer('text', name, url);
        return;
      }
      if (kind === 'video' || kind === 'audio') {
        try { window.webcat.browser.open(url); this.toast('已用浏览器打开'); }
        catch (e) { this.toast(url); }
        return;
      }
      // 其它类型：下载到系统
      try { window.webcat.browser.open(url + '&dl=1'); this.toast('已开始下载'); }
      catch (e) { this.toast(url); }
    },

    kindOfName(name) {
      const e = $path.extName(name);
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif'].indexOf(e) >= 0) return 'image';
      if (['mp4', 'webm', 'mov', 'm4v', 'ogv', 'avi', 'mkv'].indexOf(e) >= 0) return 'video';
      if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac'].indexOf(e) >= 0) return 'audio';
      if (['txt', 'md', 'json', 'csv', 'log', 'ini', 'conf', 'yml', 'yaml', 'xml',
        'html', 'htm', 'css', 'js', 'php', 'sql'].indexOf(e) >= 0) return 'text';
      return 'file';
    },

    openDriveViewer(kind, title, url) {
      const box = el('driveViewer');
      const img = el('driveViewerImg');
      const pre = el('driveViewerText');
      el('driveViewerTitle').textContent = title;
      box.classList.remove('hidden');
      if (kind === 'image') {
        pre.classList.add('hidden');
        img.classList.remove('hidden');
        img.src = url;
      } else {
        img.classList.add('hidden');
        pre.classList.remove('hidden');
        pre.textContent = '加载中…';
        fetch(url).then((r) => r.text()).then((t) => {
          pre.textContent = t.length > 300000 ? (t.slice(0, 300000) + '\n…(已截断)') : t;
        }).catch((e) => { pre.textContent = '读取失败：' + e.message; });
      }
    },

    closeDriveViewer() {
      el('driveViewer').classList.add('hidden');
      el('driveViewerImg').src = '';
      el('driveViewerText').textContent = '';
    },

    openPma() {
      if (!Store.data.handle) { this.toast('请先选择站点目录（数据库在 db/ 下）'); return; }
      if (!Store.data.token) { this.toast('请先登录账号'); this.showView('auth'); return; }
      const u = el('pmaUser'); if (u) u.textContent = Store.data.username || '—';
      try {
        window.webcat.browser.open(this.PMA);
        this.toast('已打开 phpMyAdmin，用同一账号登录');
      } catch (e) {
        this.toast(this.PMA);
      }
    },

    /* ================= 接入 API（给其他网页/程序用） ================= */
    apiKey: '',

    async openApiPage() {
      if (!Store.data.token) { this.toast('请先登录账号'); this.showView('auth'); return; }
      this.showView('api');
      el('apiEndpoint').textContent = 'https://pp5.xuu8t6.cn/top/api.php';
      el('apiSite').textContent = Store.data.url || '—';
      const short = this.shortCode();
      el('apiShort').textContent = short || '—';
      el('apiKeyVal').value = '加载中…';
      try {
        const r = await API.call('apiKey', { token: Store.data.token });
        this.applyApiKey(r.key);
        el('apiEndpoint').textContent = r.endpoint || 'https://pp5.xuu8t6.cn/top/api.php';
        el('apiSite').textContent = r.site || Store.data.url || '—';
      } catch (e) {
        el('apiKeyVal').value = '获取失败：' + e.message;
      }
    },

    async resetApiKey() {
      if (!Store.data.token) return this.toast('请先登录');
      if (!confirm('重置后旧的 Key 立即失效，确定吗？')) return;
      try {
        const r = await API.call('apiKey', { token: Store.data.token, reset: 1 });
        this.applyApiKey(r.key);
        this.toast('Key 已重置为新的');
      } catch (e) { this.toast('重置失败：' + e.message); }
    },

    shortCode() {
      const m = /\/top\/([a-z0-9]{6,64})\/?$/.exec(Store.data.url || '');
      return m ? m[1] : '';
    },

    applyApiKey(key) {
      this.apiKey = key || '';
      el('apiKeyVal').value = key || '—';
      const short = this.shortCode();
      const ep = 'https://pp5.xuu8t6.cn/top/api.php';
      const site = (Store.data.url || '').replace(/\/$/, '');

      el('codeRead').textContent =
        '<!-- 图片 / 文件直链（其他网页可直接引用，支持跨域） -->\n' +
        '<img src="' + site + '/?p=logo.png">\n\n' +
        '<!-- 读取文本 / JSON -->\n' +
        "const r = await fetch('" + ep + "?ac=get&key=" + key + "&path=data/config.json&raw=1');\n" +
        'const text = await r.text();\n\n' +
        '// 也可以用短码直链（不需要 key，读取公开文件）\n' +
        "// " + site + '/?p=about.html';

      el('codeWrite').textContent =
        "await fetch('" + ep + "?ac=put', {\n" +
        "  method: 'POST',\n" +
        "  headers: { 'Content-Type': 'application/json' },\n" +
        '  body: JSON.stringify({\n' +
        "    key: '" + key + "',\n" +
        "    path: 'data/config.json',\n" +
        '    content: JSON.stringify({ hello: "world" })\n' +
        '  })\n' +
        '});\n\n' +
        '// 上传其他格式（base64）\n' +
        '// { key, path: "img/a.png", b64: "..." }';

      this.log('API 已就绪：' + short);
    },

    copyApiAll() {
      const short = this.shortCode();
      const txt =
        '站点地址：' + (Store.data.url || '') + '\n' +
        '接口地址：https://pp5.xuu8t6.cn/top/api.php\n' +
        '短码：' + short + '\n' +
        'API Key：' + (this.apiKey || '') + '\n\n' +
        '接口：\n' +
        '  ac=put    { key, path, content }  写文本\n' +
        '  ac=put    { key, path, b64 }      写二进制\n' +
        '  ac=get    ?key=&path=&raw=1       直接输出\n' +
        '  ac=list   { key }                 文件清单\n' +
        '  ac=delete { key, paths:[..] }     删除\n';
      this.copyText(txt, '全部配置已复制');
    },

    async copyText(text, okMsg) {
      try {
        if (window.webcat && window.webcat.clipboard) window.webcat.clipboard.set(String(text || ''));
        else await navigator.clipboard.writeText(String(text || ''));
        this.toast(okMsg || '已复制');
      } catch (e) { this.toast(String(text || '')); }
    },

    openTutorial() {
      try {
        window.webcat.browser.open(this.TUTORIAL);
        this.toast('已打开教程页，可点「复制全文」发给 AI');
      } catch (e) {
        this.toast(this.TUTORIAL);
      }
    },

    async copyTutorial() {
      const url = this.TUTORIAL;
      try {
        if (window.webcat && window.webcat.clipboard) window.webcat.clipboard.set(url);
        else await navigator.clipboard.writeText(url);
        this.toast('教程链接已复制：' + url);
      } catch (e) {
        this.toast(url);
      }
    },

    /* ================= 诊断 ================= */
    async doPing() {
      el('pingVal').textContent = '测试中…';
      const t0 = Date.now();
      try {
        await API.ping();
        const ms = Date.now() - t0;
        el('pingVal').textContent = ms + ' ms';
        this.toast('服务器延迟 ' + ms + ' ms');
      } catch (e) {
        el('pingVal').textContent = '失败';
        this.toast('Ping 失败：' + e.message);
      }
    },

    async doCheck() {
      el('dnsVal').textContent = '检测中…';
      try {
        const r = await API.ping();
        el('dnsVal').textContent = '正常 · PHP ' + r.php;
        this.toast('接口正常 · PHP ' + r.php + ' · 心跳 ' + r.beat + 's');
      } catch (e) {
        el('dnsVal').textContent = '失败';
        this.toast('连通性异常：' + e.message);
      }
    },

    /** 局域网通道诊断：直接试启动一次再停掉，把每个端口的错误打出来 */
    async doLanCheck() {
      el('lanVal').textContent = '检测中…';
      if (!Lan.supported()) {
        el('lanVal').textContent = '不支持';
        return this.toast('当前 App 没有局域网能力（打包时未包含 webcat.socket）');
      }
      try {
        const addr = await Lan.start(Store.data.ftpPort || 21, Store.data.ftpPass || 'test');
        el('lanVal').textContent = addr;
        this.toast('局域网通道正常：' + addr);
        if (!this.ftpOn) await Lan.stop();      // 只是测试，没开就关掉
      } catch (e) {
        const d = e.detail || e.message || '';
        el('lanVal').textContent = '失败';
        this.log('局域网诊断失败：' + d.replace(/\n/g, '；'));
        this.toast('诊断失败：' + (d.split('\n')[0] || ''));
        const hint = el('ftpHint');
        if (hint) hint.textContent = '诊断结果：\n' + d;
        this.showView('ftpCfg');
        el('ftpAddr').value = '启动失败';
      }
    },

    /* ================= 目录 / 文件 ================= */
    async changeDir() {
      if (!window.webcat || !window.webcat.ext) {
        this.toast('目录选择需要原生桥：请在 WebCatX App 内运行，或点登录页提示重试');
        return;
      }
      try {
        const r = await window.webcat.ext.pickDirectory();
        if (!r || !r.ok) return;
        FS.setHandle(this.restoreHandle(r.handle));
        Store.save({ handle: JSON.stringify({ handle: r.handle }) });
        await Store.clearBaseline();
        Sync.baseline = {};
        Sync.baselineLoaded = false;
        this.cwd = '';
        this.toast('站点根目录：' + this.pathOfHandle(this.restoreHandle(r.handle)));
        this.renderServers();

        await Sync.checkDir();
        if (Store.data.token) {
          try { await Sync.bootstrap(); } catch (e) { this.log('对齐失败：' + e.message); }
        }
        this.renderServers();
        if (this.view === 'files') this.renderList();
        if (this.serverOn) { await Sync.start(Store.data.token); Sync.tickNow(); }
      } catch (e) {
        this.toast('选择失败：' + (e.message || ''));
      }
    },

    async renderList() {
      const list = el('fileList');
      el('cwd').textContent = '/' + (this.cwd || '');
      el('filesTitle').textContent = this.cwd ? '/' + this.cwd : '文件管理器';
      if (!Store.data.handle) { list.innerHTML = '<li><span class="f-meta">请先选择站点根目录</span></li>'; return; }
      try {
        const items = await FS.list(this.cwd);
        items.sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name));
        list.innerHTML = '';
        if (!items.length) { list.innerHTML = '<li><span class="f-meta">目录为空，点「＋ 文件」新建</span></li>'; return; }
        items.forEach((it) => {
          if (it.name.charAt(0) === '.') return;
          const p = this.cwd ? this.cwd + '/' + it.name : it.name;
          const li = document.createElement('li');
          li.innerHTML = '<svg class="svg f-ico"><use href="#' + (it.isDir ? 'i-folder' : this.iconOf(it.name)) + '"/></svg>'
            + '<div class="f-main"><div class="f-name"></div><div class="f-meta">'
            + (it.isDir ? '文件夹' : this.sizeText(it.size)) + '</div></div>'
            + '<button class="f-act" data-act="rename"><svg class="svg"><use href="#i-edit"/></svg></button>'
            + '<button class="f-act" data-act="del"><svg class="svg"><use href="#i-trash"/></svg></button>';
          li.querySelector('.f-name').textContent = it.name;
          li.addEventListener('click', (e) => {
            if (e.target.closest('[data-act]')) return;
            if (it.isDir) { this.cwd = p; this.renderList(); } else this.openFile(p, 'saf');
          });
          li.querySelector('[data-act="rename"]').addEventListener('click', (e) => { e.stopPropagation(); this.renameItem(p, it.name); });
          li.querySelector('[data-act="del"]').addEventListener('click', (e) => { e.stopPropagation(); this.delItem(p, it.name); });
          list.appendChild(li);
        });
      } catch (e) { this.log('读取目录失败：' + e.message); }
    },

    iconOf(name) {
      const e = $path.extName(name);
      if (e === 'html' || e === 'htm') return 'i-globe';
      if (e === 'php') return 'i-code';
      if (e === 'css') return 'i-palette';
      if (e === 'js' || e === 'mjs') return 'i-code';
      if (e === 'json' || e === 'yml' || e === 'yaml' || e === 'ini' || e === 'cnf') return 'i-gear';
      if (e === 'sql' || e === 'db') return 'i-db';
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg'].indexOf(e) >= 0) return 'i-box';
      return 'i-file';
    },

    sizeText(n) {
      n = n | 0;
      if (n < 1024) return n + ' B';
      if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
      return (n / 1048576).toFixed(1) + ' MB';
    },

    goUp() {
      if (!this.cwd) return;
      const i = this.cwd.lastIndexOf('/');
      this.cwd = i < 0 ? '' : this.cwd.slice(0, i);
      this.renderList();
    },

    async pullFromServer() {
      if (!this.ensureDirReady()) return;
      if (!Store.data.token) return this.toast('请先登录');
      this.toast('正在从服务器对齐…');
      try {
        await Sync.bootstrap();
        await Sync.pullServerChanges();
        this.renderList();
        this.toast('对齐完成：本地 ' + (Sync.localCount || 0) + ' 个文件');
      } catch (e) { this.toast('拉取失败：' + (e.message || e)); }
    },

    newFile() {
      if (!this.ensureDirReady()) return;
      this.openModal('新建文件（可选后缀）', 'index.html', (v) => {
        if (!v) return;
        let name = v;
        if (!/\.[a-z0-9]+$/i.test(name)) name += '.html';
        const p = this.cwd ? this.cwd + '/' + name : name;
        const ext = $path.extName(name);
        const tpl = TPL[ext] !== undefined ? TPL[ext] : '';
        FS.writeText(p, tpl).then(() => {
          this.toast('已创建 ' + name);
          this.renderList();
          this.openFile(p, 'saf');
          if (this.serverOn) setTimeout(() => Sync.tickNow(), 600);
        }).catch((e) => this.toast('创建失败：' + e.message));
      }, true);
    },

    newDir() {
      if (!this.ensureDirReady()) return;
      this.openModal('新建文件夹', '', (v) => {
        if (!v) return;
        const p = this.cwd ? this.cwd + '/' + v : v;
        FS.ensureDir(p).then(() => { this.toast('已创建 ' + v); this.renderList(); })
          .catch((e) => this.toast('创建失败：' + e.message));
      });
    },

    renameItem(p, old) {
      this.openModal('重命名', old, (v) => {
        if (!v || v === old) return;
        const np = p.slice(0, p.length - old.length) + v;
        Promise.resolve(FS.rename(p, np))
          .then(() => { this.toast('已重命名'); this.renderList(); if (this.serverOn) setTimeout(() => Sync.tickNow(), 400); })
          .catch((e) => this.toast('重命名失败：' + e.message));
      }, false, true);
    },

    async delItem(p, name) {
      if (!confirm('删除「' + name + '」？\n（会同时从服务器移除）')) return;
      const ok = await FS.remove(p);
      if (ok) { this.toast('已删除'); this.renderList(); if (this.serverOn) setTimeout(() => Sync.tickNow(), 400); }
      else this.toast('删除失败');
    },

    /* ================= 编辑器 ================= */
    async openFile(p, src) {
      this.editingSrc = src || 'saf';
      const ext = $path.extName(p);
      if (TEXT_EXT.indexOf(ext) < 0 && ext !== '') {
        if (this.editingSrc === 'saf' && confirm('该类型不支持文本编辑，用系统应用打开？')) {
          try { window.webcat.ext.openFile(FS.handle, p); } catch (e) { this.toast('无法打开'); }
        } else this.toast('该类型不支持编辑');
        return;
      }
      try {
        const store = this.editingSrc === 'fs' ? FSP : FS;
        const st = await store.stat(p);
        if ((st.size | 0) > 2 * 1024 * 1024) return this.toast('文件过大（>2MB）');
        const text = this.editingSrc === 'fs' ? await FSP.readText(p) : await FS.readText(p);
        this.editing = p;
        el('editName').textContent = (this.editingSrc === 'fs' ? '[DATA] ' : '') + p;
        el('editor').value = text;
        this.showView('edit');
      } catch (e) { this.toast('读取失败：' + e.message); }
    },

    async saveFile() {
      if (!this.editing) return;
      const src = this.editingSrc;
      try {
        if (src === 'fs') await FSP.writeText(this.editing, el('editor').value);
        else await FS.writeText(this.editing, el('editor').value);
        this.toast('已保存');
        this.closeEditor();
        if (src === 'saf' && this.serverOn) setTimeout(() => Sync.tickNow(), 400);
      } catch (e) { this.toast('保存失败：' + e.message); }
    },

    closeEditor() {
      const p = this.editing;
      const src = this.editingSrc;
      this.editing = '';
      this.editingSrc = 'saf';
      if (src === 'fs') { this.showView('mysql'); this.renderMysql(); return; }
      if (p === HOST_JSON) { this.showView('hostForm'); return; }
      this.showView('files');
      this.renderList();
    },

    /* ================= 其它 ================= */
    async copyUrl() {
      const u = Store.data.url || '';
      if (!u || !this.serverOn) return this.toast('当前无公网地址');
      try {
        if (window.webcat && window.webcat.clipboard) window.webcat.clipboard.set(u);
        else await navigator.clipboard.writeText(u);
        this.toast('已复制：' + u);
      } catch (e) { this.toast(u); }
    },

    openUrl() {
      const u = Store.data.url || '';
      if (!u || !this.serverOn) return this.toast('当前无公网地址');
      try { window.webcat.browser.open(u); } catch (e) { this.toast(u); }
    },

    showView(name) {
      this.view = name;
      Object.keys(VIEW_IDS).forEach((k) => {
        const node = el(VIEW_IDS[k]);
        if (node) node.classList.toggle('hidden', k !== name);
      });
      const isTab = TABS.indexOf(name) >= 0;
      el('tabbar').classList.toggle('hidden', !isTab);
      document.querySelectorAll('.tabbar button').forEach((b) => {
        b.classList.toggle('on', b.dataset.go === name);
      });
      // 网盘浏览页每 4 秒自动刷新（能看到刚下发的文件）
      if (this._driveTimer && name !== 'drive') {
        clearInterval(this._driveTimer);
        this._driveTimer = null;
      }
      if (name === 'drive' && !this._driveTimer) {
        this._driveTimer = setInterval(() => {
          if (this.view === 'drive') this.renderDriveList();
        }, 4000);
      }
      this.renderServers();
      if (name === 'mysql') this.renderMysql();
    },

    openModal(title, value, onOk, showTpl, selectAll) {
      el('modalTitle').textContent = title;
      el('modalInput').value = value || '';
      el('modalTpl').classList.toggle('hidden', !showTpl);
      el('modal').classList.remove('hidden');
      this.modalOk = onOk;
      setTimeout(() => { el('modalInput').focus(); if (selectAll) el('modalInput').select(); }, 80);
    },

    closeModal() { el('modal').classList.add('hidden'); this.modalOk = null; },

    toast(msg) { Bridge.toast(msg); this.log(msg); },
    log(msg) {
      const t = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      el('log').textContent = t + '  ' + msg;
    },
  };

  global.App = App;
  document.addEventListener('DOMContentLoaded', () => App.init());
})(window);
