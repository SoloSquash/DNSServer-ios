/* sync.js —— 双向同步引擎
 * 心跳（3s，独立定时器，只续命，不被同步任务阻塞）
 * 同步（5s，串行循环：先拉服务器变化，再推本地变化）
 */
(function (global) {
  'use strict';

  const HEARTBEAT_MS = 2000;     // 心跳间隔（服务端容忍 10s）
  const SYNC_MS = 2000;          // 同步轮询间隔（2 秒）
  const MAX_UPLOAD = 8 * 1024 * 1024;
  const SKIP_NAMES = ['.DS_Store', 'Thumbs.db'];
  // 二进制类型：这些文件只做「上行」，不覆盖手机上的原文件（避免写坏原图）
  const BIN_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'heic',
    'mp4', 'webm', 'mov', 'avi', 'mkv', 'mp3', 'wav', 'ogg', 'm4a', 'flac',
    'zip', 'rar', '7z', 'gz', 'pdf', 'woff', 'woff2', 'ttf', 'otf', 'eot',
    'apk', 'jar', 'bin', 'so'];

  function isBinName(name) {
    const e = String(name || '');
    const i = e.lastIndexOf('.');
    if (i < 0) return false;
    return BIN_EXT.indexOf(e.slice(i + 1).toLowerCase()) >= 0;
  }

  const Sync = {
    token: '',
    running: false,
    hbTimer: null,
    syncTimer: null,
    syncing: false,
    online: false,
    needsResync: false,
    baseline: {},
    baselineLoaded: false,
    fileCount: 0,
    lastBeat: 0,
    lastError: '',
    dirOk: false,
    localCount: 0,
    dyn: false,
    canDyn: false,

    onState: null,    // (kind, text)
    onLog: null,      // (text)
    onExpired: null,  // () => void
    onUrl: null,      // (url) 服务器返回的固定公网地址

    log(msg) { this.onLog && this.onLog(msg); },

    async start(token) {
      this.token = token;
      if (!this.baselineLoaded) {
        try { this.baseline = await Store.loadBaseline(); } catch (e) { this.baseline = {}; }
        this.baselineLoaded = true;
      }
      if (this.running) return;      // 幂等
      this.running = true;
      this.lastError = '';
      this.hbLoop();
      this.syncLoop();
    },

    stop() {
      this.running = false;
      clearTimeout(this.hbTimer);
      clearTimeout(this.syncTimer);
      this.hbTimer = this.syncTimer = null;
      this.setState('off', '已停止');
    },

    /** 退出/切换账号：停掉并清空本地基线 */
    async reset() {
      this.stop();
      this.baseline = {};
      this.baselineLoaded = false;
      this.needsResync = false;
      this.fileCount = 0;
      await Store.clearBaseline();
    },

    setState(kind, text) { this.onState && this.onState(kind, text); },

    /* ---------- 心跳：只续命 ---------- */
    async hbLoop() {
      if (!this.running) return;
      try {
        const r = await API.beat(this.token);
        this.online = true;
        this.lastBeat = Date.now();
        this.lastError = '';                 // 成功即清空错误
        this.dyn = !!r.dyn;
        this.canDyn = !!r.canDyn;
        if (r.url && r.url !== Store.data.url) {   // 服务器地址变更（如旧版 /s/ 形式）自动纠正
          Store.save({ url: r.url });
          this.onUrl && this.onUrl(r.url);
        }
        if (r.resync) {
          this.needsResync = true;
          this.log('服务器镜像已清空（曾离线），准备重新同步');
        }
        this.setState('on', FS.handle ? ('在线 · ' + this.fileCount + ' 个文件') : '在线 · 待绑定目录');
      } catch (e) {
        this.online = false;
        this.lastError = (e && e.message) ? e.message : String(e);
        this.handleError(e, '心跳');
        if (!this.running) return;
        this.setState('off', '离线：' + this.lastError);
      }
      if (this.running) this.hbTimer = setTimeout(() => this.hbLoop(), HEARTBEAT_MS);
    },

    /* ---------- 同步循环 ---------- */
    async syncLoop() {
      if (!this.running) return;
      if (FS.handle && !this.syncing) {
        this.syncing = true;
        try {
          if (!this.dirOk) await this.checkDir();
          if (this.needsResync) {
            this.needsResync = false;
            await Store.clearBaseline();
            this.baseline = {};
            await this.bootstrap();
          }
          await this.pullServerChanges();
          await this.pushLocal();
        } catch (e) {
          this.handleError(e, '同步');
        } finally {
          this.syncing = false;
        }
      }
      if (this.running) this.syncTimer = setTimeout(() => this.syncLoop(), SYNC_MS);
    },

    /** 校验 SAF 目录是否仍可读写 */
    async checkDir() {
      try {
        await FS.list('');
        this.dirOk = true;
        this.lastError = '';
        return true;
      } catch (e) {
        this.dirOk = false;
        this.lastError = e.message;
        this.log('⚠ 目录不可用：' + e.message);
        return false;
      }
    },

    /** 手动触发一次同步（保存文件后调用） */
    tickNow() {
      if (!this.running) { this.syncLoop(); return; }
      clearTimeout(this.syncTimer);
      this.syncing = false;
      this.syncLoop();
    },

    /** 立即心跳（从后台回到前台时调用） */
    hbNow() {
      if (!this.running) return;
      clearTimeout(this.hbTimer);
      this.hbLoop();
    },

    handleError(e, where) {
      const msg = e && e.message ? e.message : String(e);
      this.lastError = msg;
      this.log('⚠ ' + where + '：' + msg);
      if ((e && e.code === 401) || /登录已失效|登录已过期|401/.test(msg)) {
        this.stop();
        this.onExpired && this.onExpired();
      }
    },

    /* ---------- 服务器 → 手机 ---------- */
    async pullServerChanges() {
      const r = await API.pending(this.token);
      this.fileCount = r.count || 0;
      if (r.pending && r.pending.length) await this.pullPending(r.pending);
    },

    async pullPending(list) {
      const dels = list.filter(p => p.op === 'del').map(p => p.path);
      const puts = list.filter(p => p.op === 'put').map(p => p.path);

      if (dels.length) {
        for (const p of dels) {
          await FS.remove(p);
          delete this.baseline[p];
        }
        await API.ack(this.token, dels);
        this.log('服务器删除 ' + dels.length + ' 个文件，已同步到手机');
      }

      for (let i = 0; i < puts.length; i += 20) {
        const chunk = puts.slice(i, i + 20);
        const r = await API.pull(this.token, chunk);
        const acked = [];
        for (const f of r.files) {
          // 二进制文件：本地已有且大小不同 → 不覆盖（保护手机上的原图/原文件）
          if (isBinName(f.path)) {
            const local = await FS.stat(f.path).catch(() => null);
            if (local && local.exists && (local.size | 0) > 0 && (local.size | 0) !== (f.size | 0)) {
              this.log('⚠ 已有同名文件且大小不同，保留本地：' + f.path + '（服务器 ' + f.size + 'B / 本地 ' + (local.size | 0) + 'B）');
              acked.push(f.path);
              continue;
            }
          }

          if (await this._localChanged(f.path)) await this._saveConflict(f.path);
          try {
            await FS.writeB64(f.path, f.b64);
          } catch (e) {
            this.lastError = '写入本地失败：' + f.path;
            this.log('⚠ 写入本地失败：' + f.path + '（' + e.message + '）');
            continue;
          }
          const st = await FS.stat(f.path);
          if (!st || !st.exists) {
            this.lastError = '本地文件未生成：' + f.path;
            this.log('⚠ 本地文件未生成：' + f.path);
            continue;
          }
          // 写入后校验大小，发现不一致立刻提示（防止静默损坏）
          if ((st.size | 0) !== (f.size | 0)) {
            this.lastError = '写入大小不符：' + f.path;
            this.log('⚠ 写入大小不符：' + f.path + ' 期望 ' + f.size + 'B，实际 ' + (st.size | 0) + 'B');
          }
          this.baseline[f.path] = { mtime: $path.toSec(st.modified), size: st.size | 0 };
          acked.push(f.path);
        }
        for (const d of r.deleted || []) {
          await FS.remove(d);
          delete this.baseline[d];
        }
        await API.ack(this.token, acked.concat(r.deleted || []));
        if (r.files.length) this.log('服务器 → 手机：' + r.files.length + ' 个文件');
      }
      await Store.saveBaseline(this.baseline);
    },

    /* ---------- 手机 → 服务器（单文件上传 + 内容比对） ---------- */
    async pushLocal() {
      const local = await this._scanLocal();
      const changed = [];
      const removed = [];

      for (const p in local) {
        const b = this.baseline[p];
        if (!b) { changed.push(p); continue; }
        if (b.mtime !== local[p].mtime || b.size !== local[p].size) changed.push(p);
      }
      for (const p in this.baseline) if (!(p in local)) removed.push(p);

      if (removed.length) {
        await API.del(this.token, removed);
        removed.forEach(p => delete this.baseline[p]);
        this.log('手机 → 服务器：删除 ' + removed.length + ' 个文件');
      }

      for (const p of changed) {
        if (!this.running) return;
        const st = local[p];
        if (st.size > MAX_UPLOAD) {
          this.baseline[p] = st;
          this.log('跳过超大文件：' + p);
          continue;
        }

        let b64;
        try { b64 = await FS.readB64(p); } catch (e) { continue; }

        // 二进制文件：校验读到的数据量是否与文件大小一致，不一致就不上传（避免写坏服务器文件）
        if (isBinName(p)) {
          if (!b64) { this.log('⚠ 读取为空，跳过：' + p); continue; }
          const approx = Math.floor(b64.length * 0.75);
          if (st.size > 0 && Math.abs(approx - st.size) > 8) {
            this.lastError = '读取大小不符：' + p;
            this.log('⚠ 读取大小不符，跳过上传：' + p + '（文件 ' + st.size + 'B，读到约 ' + approx + 'B）');
            continue;
          }
        }

        // 内容没变（只是时间戳/大小记录漂移）→ 只更新基线，不重复上传
        const h = hashStr(b64);
        const b = this.baseline[p];
        if (b && b.hash && b.hash === h) {
          this.baseline[p] = { mtime: st.mtime, size: st.size, hash: h };
          continue;
        }

        await this._pushOne(p, b64, st.mtime, h, st.size);
      }

      await Store.saveBaseline(this.baseline);
    },

    /** 单个文件一次请求 */
    async _pushOne(path, b64, mtime, hash, size) {
      const r = await API.push(this.token, [{ path, b64, mtime }]);
      const w = (r.written || [])[0];
      if (w) {
        this.baseline[path] = { mtime: $path.toSec(w.mtime), size: w.size | 0, hash };
        this.log('上传 ' + path + '（' + (size < 1024 ? size + 'B' : (size / 1024).toFixed(1) + 'KB') + '）');
      }
      if (r.errors && r.errors.length) this.log('上传失败 ' + path + '：' + r.errors[0].error);

      /* 冲突：服务器端也改过 → 服务器版本覆盖本地，本地版本留副本 */
      if (r.conflicts && r.conflicts.length) {
        const pr = await API.pull(this.token, r.conflicts);
        for (const f of pr.files) {
          await this._saveConflict(f.path);
          await FS.writeB64(f.path, f.b64);
          const st = await FS.stat(f.path);
          this.baseline[f.path] = { mtime: $path.toSec(st.modified), size: st.size | 0 };
        }
        await API.ack(this.token, r.conflicts);
        this.log('检测到冲突，已保留本地副本');
      }
    },

    /* ---------- 工具 ---------- */
    async _scanLocal() {
      const out = {};
      const walk = async (dir, isRoot) => {
        let items = [];
        try {
          items = await FS.list(dir);
        } catch (e) {
          if (isRoot) throw e;          // 根目录读不了 → 交给上层报错，别静默失败
          return;
        }
        for (const it of items) {
          if (SKIP_NAMES.indexOf(it.name) >= 0) continue;
          if (it.name.charAt(0) === '.') continue;   // 跳过隐藏文件/目录
          const p = dir ? dir + '/' + it.name : it.name;
          if (it.isDir) { await walk(p, false); continue; }
          out[p] = { mtime: $path.toSec(it.modified), size: it.size | 0 };
        }
      };
      await walk('', true);
      this.localCount = Object.keys(out).length;
      this.dirOk = true;
      return out;
    },

    _localChanged(p) {
      const b = this.baseline[p];
      if (!b) return Promise.resolve(false);
      return FS.stat(p).then((st) => {
        if (!st || !st.exists) return false;
        return $path.toSec(st.modified) !== b.mtime || (st.size | 0) !== b.size;
      }).catch(() => false);
    },

    async _saveConflict(p) {
      try {
        const b64 = await FS.readB64(p);
        if (!b64) return;
        const d = new Date();
        const stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
          + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
        const name = $path.baseName(p);
        const dot = name.lastIndexOf('.');
        const copy = (dot > 0)
          ? p.slice(0, p.length - name.length) + name.slice(0, dot) + '.conflict-' + stamp + name.slice(dot)
          : p + '.conflict-' + stamp;
        await FS.writeB64(copy, b64);
        this.log('冲突副本：' + copy);
      } catch (e) { /* ignore */ }
    },

    /** 建立初始基线：服务器有本地无（或服务器更新）→ 拉取；本地有服务器无 → 留给上传 */
    async bootstrap() {
      const man = await API.manifest(this.token);
      const local = await this._scanLocal();
      const sMap = {};
      (man.files || []).forEach(f => { sMap[f.path] = f; });

      const needPull = [];
      for (const p in sMap) {
        const l = local[p];
        if (!l) { needPull.push(p); continue; }
        if ($path.toSec(sMap[p].mtime) > l.mtime + 2) needPull.push(p);
        else this.baseline[p] = l;
      }
      if (needPull.length) await this.pullPending(needPull.map(p => ({ path: p, op: 'put' })));
      await Store.saveBaseline(this.baseline);
      this.fileCount = (man.files || []).length;
      this.log('初始化完成：服务器 ' + (man.files || []).length + ' 个，本地 ' + Object.keys(local).length + ' 个文件');
    },
  };

  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  /** 内容指纹（FNV-1a + 长度），用于判断「内容是否真的变了」 */
  function hashStr(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16) + ':' + s.length;
  }

  global.Sync = Sync;
})(window);
