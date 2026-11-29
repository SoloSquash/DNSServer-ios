/* drive.js —— 网盘「按需加载」：只上传清单，文件被点开时才上传
 * 手机 dnsmk/ 文件夹 ⇄ 服务器清单 + 按需缓存
 */
(function (global) {
  'use strict';

  const CYCLE_MS = 1500;          // 网页上传后 1.5 秒内下发到手机
  const MAX_UPLOAD = 8 * 1024 * 1024;
  const STATE_FILE = 'drive_state.json';
  const DIR_ROOT = 'dnszxcv';         // 固定网盘目录（手机上的真实存储位置）
  const SKIP = ['.DS_Store', 'Thumbs.db'];

  const DriveSync = {
    running: false,
    syncing: false,
    timer: null,
    token: '',
    lastHash: '',
    fileCount: 0,
    lastError: '',
    lastResult: '',
    onLog: null,
    onState: null,

    log(m) {
      this.lastResult = m;
      this.onLog && this.onLog(m);
    },

    async start(token) {
      if (!token || !FS.handle) return;
      this.token = token;
      if (this.running) return;
      this.running = true;
      this.log('网盘清单同步已启动');
      this.loop();
    },

    stop() {
      this.running = false;
      clearTimeout(this.timer);
      this.timer = null;
      this.onState && this.onState(false, this.fileCount);
    },

    /** 立刻跑一轮（网页上传后 / 打开网盘浏览页时） */
    tickNow() {
      if (!this.running) { return; }
      clearTimeout(this.timer);
      this.syncing = false;
      this.loop();
    },

    async loop() {
      if (!this.running) return;
      if (!this.syncing) {
        this.syncing = true;
        try {
          await this.cycle();
          this.lastError = '';
          this.onState && this.onState(true, this.fileCount);
        } catch (e) {
          this.lastError = e.message || String(e);
          this.onState && this.onState(false, this.fileCount);
        }
        this.syncing = false;
      }
      if (this.running) this.timer = setTimeout(() => this.loop(), CYCLE_MS);
    },

    /* ---------- 一轮：上传清单 + 处理指令 ---------- */
    async cycle() {
      if (!FS.handle) return;
      const list = await this.scanDir();
      this.fileCount = list.length;

      const hash = this.hashList(list);
      const changed = hash !== this.lastHash;

      const payload = changed ? list : [];
      const r = await API.call('driveManifest', {
        token: this.token,
        files: payload,
        storage: this.getStorage(),
      });

      if (changed) this.lastHash = hash;

      const wants = r.wants || [];
      if (wants.length) await this.uploadWanted(wants);

      const downloads = r.downloads || [];   // 网页上传的新文件 → 存到手机
      if (downloads.length) await this.saveToLocal(downloads);

      const deletes = r.deletes || [];       // 网页删除 → 手机也删
      if (deletes.length) await this.applyDeletes(deletes);

      const moves = r.moves || [];           // 网页移动 → 手机也移
      if (moves.length) await this.applyMoves(moves);
    },

    /** 手机容量（给网盘页显示） */
    getStorage() {
      try {
        const info = window.webcat && window.webcat.sys && window.webcat.sys.info();
        if (!info) return null;
        const total = info.storageInternalTotal || 0;
        const free = info.storageInternalFree || 0;
        if (!total) return null;
        return { total: total, free: free };
      } catch (e) { return null; }
    },

    /* ---------- 执行网页下发的删除 ---------- */
    async applyDeletes(paths) {
      const done = [];
      for (const rel of paths) {
        try {
          await FS.remove(DIR_ROOT + '/' + rel);
          done.push(rel);
          this.log('已删除 ' + rel);
        } catch (e) { this.log('删除失败 ' + rel + '：' + (e.message || e)); }
      }
      if (done.length) {
        try { await API.call('driveDone', { token: this.token, deletes: done }); } catch (e) { /* ignore */ }
        this.lastHash = '';   // 强制下轮重传清单
      }
    },

    /* ---------- 执行网页下发的移动 ---------- */
    async applyMoves(moves) {
      const done = [];
      for (const m of moves) {
        try {
          const from = DIR_ROOT + '/' + m.from;
          const to = DIR_ROOT + '/' + m.to;
          const dir = $path.parentOf(to);
          if (dir) await FS.ensureDir(dir);
          await FS.rename(from, to);
          done.push(m.from);
          this.log('已移动 ' + m.from + ' → ' + m.to);
        } catch (e) { this.log('移动失败 ' + m.from + '：' + (e.message || e)); }
      }
      if (done.length) {
        try { await API.call('driveDone', { token: this.token, moves: done }); } catch (e) { /* ignore */ }
        this.lastHash = '';
      }
    },

    /* ---------- 网页上传的文件 → 保存到手机 dnszxcv，然后通知服务器删缓存 ---------- */
    async saveToLocal(paths) {
      const done = [];
      for (const rel of paths) {
        try {
          const local = DIR_ROOT + '/' + rel;
          const dir = $path.parentOf(local);
          if (dir) await FS.ensureDir(dir);

          // ① 优先：原生下载直接落盘（不经过 base64）
          try {
            await FS.downloadTo(local, this.fileUrl(rel));
          } catch (e1) {
            this.log('原生下载失败，改用 base64：' + (e1.message || e1));
            // ② 回退：取 base64 再写
            const r = await API.call('driveGet', { token: this.token, path: rel });
            if (!r.b64) throw new Error('服务器返回内容为空');
            await FS.writeB64(local, r.b64);
          }

          done.push(rel);
          this.log('已存到手机 ' + rel);
        } catch (e) {
          this.lastError = '保存失败 ' + rel + '：' + (e.message || e);
          this.log(this.lastError);
        }
        this.ping();   // 每个文件处理完补一次保活
      }
      if (done.length) {
        try { await API.call('driveSaved', { token: this.token, paths: done }); } catch (e) { /* ignore */ }
      }
    },

    /** 服务器文件直链（带站点 token） */
    fileUrl(rel) {
      return 'https://pp5.xuu8t6.cn/top/api.php?ac=driveFile&token=' +
        encodeURIComponent(this.token) + '&path=' + encodeURIComponent(rel);
    },

    /* ---------- 扫描 dnszxcv（只取路径/大小/mtime） ---------- */
    async scanDir() {
      const out = [];
      const walk = async (dir) => {
        let items = [];
        try { items = await FS.list(dir); } catch (e) { return; }
        for (const it of items) {
          if (SKIP.indexOf(it.name) >= 0) continue;
          if (it.name.charAt(0) === '.') continue;
          const p = dir ? dir + '/' + it.name : it.name;
          if (it.isDir) { await walk(p); continue; }
          out.push({
            path: p,
            size: it.size | 0,
            mtime: $path.toSec(it.modified),
          });
        }
      };
      // 目录不可用（不存在/是普通文件）→ 不扫描
      try { await FS.list(DIR_ROOT); } catch (e) { return []; }

      await walk(DIR_ROOT);
      // 去掉 dnszxcv/ 前缀，网盘里看到的路径相对它
      return out.map((f) => ({
        path: f.path.indexOf(DIR_ROOT + '/') === 0 ? f.path.slice(DIR_ROOT.length + 1) : f.path,
        size: f.size,
        mtime: f.mtime,
      }));
    },

    hashList(list) {
      // 用路径+大小+mtime 生成指纹
      let h = 2166136261;
      for (const f of list) {
        const s = f.path + ':' + f.size + ':' + f.mtime;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
      }
      return (h >>> 0).toString(16) + ':' + list.length;
    },

    /* ---------- 把被点开的文件上传 ---------- */
    async uploadWanted(paths) {
      for (const rel of paths) {
        try {
          const local = DIR_ROOT + '/' + rel;
          if (!(await FS.exists(local))) {
            // 手机里根本没有这个文件 → 回报失败（累计 3 次判为丢失并移出列表）
            try { await API.call('driveWantFail', { token: this.token, path: rel }); } catch (e) { /* ignore */ }
            this.log('文件不存在，已回报：' + rel);
            continue;
          }
          const st = await FS.stat(local);
          if ((st.size | 0) > MAX_UPLOAD) { this.log('跳过超大文件：' + rel); continue; }
          const b64 = await FS.readB64(local);
          await API.call('drivePut', { token: this.token, path: rel, b64 });
          this.log('按需上传 ' + rel);
        } catch (e) {
          this.log('按需上传失败 ' + rel + '：' + (e.message || e));
        }
        this.ping();   // 处理完一个文件就补一次保活，避免大文件期间被误判离线
      }
    },

    /** 轻量保活（不传清单，只刷新活跃时间） */
    ping() {
      if (!this.token) return;
      API.call('drivePing', { token: this.token }).catch(() => {});
    },
  };

  global.DriveSync = DriveSync;
})(window);
