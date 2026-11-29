/* bridge.js —— CatNative 桥接封装（SAF 目录读写 + 原生 HTTP） */
(function (global) {
  'use strict';

  const Bridge = {
    wc: null,
    _waiters: [],

    /** 等待 window.webcat 注入（最长 20 秒，App 启动时注入可能较慢） */
    init() {
      return new Promise((resolve) => {
        if (window.webcat) { this.wc = window.webcat; return resolve(this.wc); }
        let n = 0;
        const t = setInterval(() => {
          if (window.webcat) {
            clearInterval(t);
            this.wc = window.webcat;
            resolve(this.wc);
          } else if (++n > 400) {          // 400 × 50ms = 20s
            clearInterval(t);
            resolve(null);
          }
        }, 50);
      });
    },

    /** 再尝试一次注入检测（给界面上的「重试」用） */
    retry(timeoutMs) {
      const limit = Math.ceil((timeoutMs || 8000) / 50);
      return new Promise((resolve) => {
        if (window.webcat) { this.wc = window.webcat; return resolve(this.wc); }
        let n = 0;
        const t = setInterval(() => {
          if (window.webcat) { clearInterval(t); this.wc = window.webcat; resolve(this.wc); }
          else if (++n > limit) { clearInterval(t); resolve(null); }
        }, 50);
      });
    },

    get ok() { return !!this.wc; },

    /** 原生 HTTP POST；原生桥不可用时自动降级为 fetch（服务器已开 CORS） */
    async post(url, obj, timeoutMs) {
      const bodyStr = JSON.stringify(obj);

      if (this.wc && this.wc.network && this.wc.network.request) {
        let r;
        try {
          r = await this.wc.network.request({
            method: 'POST',
            url,
            headers: { 'Content-Type': 'application/json' },
            body: bodyStr,
            timeout: timeoutMs || 20000,
          });
        } catch (e) {
          throw new Error(friendlyNetError(e));
        }
        if (!r || r.status !== 200) throw new Error('服务器返回 HTTP ' + (r && r.status));
        return r.body;
      }

      // 降级：浏览器 fetch
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyStr,
        });
        if (!res.ok) throw new Error('服务器返回 HTTP ' + res.status);
        return await res.text();
      } catch (e) {
        throw new Error(friendlyNetError(e));
      }
    },

    toast(msg) {
      try { this.wc && this.wc.ui.toast(String(msg)); } catch (e) { /* ignore */ }
    },
  };

  /* ---------- SAF 目录文件操作（target = handle） ---------- */
  const FS = {
    handle: null,
    setHandle(h) { this.handle = h; },

    _t() {
      if (!this.handle) throw new Error('未绑定目录');
      return this.handle;
    },

    async list(path) {
      const t = this._t();
      // 注意：根目录不要传空字符串路径，部分实现会当成非法路径
      const r = path
        ? await Bridge.wc.ext.list(t, path)
        : await Bridge.wc.ext.list(t);
      if (!r || r.ok === false) {
        throw new Error((r && r.error) || '读取目录失败（授权可能已失效，请重新选择目录）');
      }
      return r.items || [];
    },

    async stat(path) {
      let r = null;
      try { r = Bridge.wc.ext.stat(this._t(), path); } catch (e) { r = null; }
      if (!r || r.ok === false) return { exists: false, isDir: false, size: 0, modified: 0 };
      // ext.stat 只返回 {ok,size,isDir,modified}，这里补一个 exists 便于上层判断
      return {
        exists: true,
        isDir: !!r.isDir,
        size: r.size | 0,
        modified: r.modified || 0,
      };
    },

    async exists(path) {
      const r = Bridge.wc.ext.exists(this._t(), path);
      return !!(r && r.exists);
    },

    async readB64(path) {
      const r = await Bridge.wc.ext.readFile(this._t(), path, 'base64');
      let s = String((r && r.content) || '');
      // 兼容不同实现：去掉 dataURL 前缀与换行/空白，保证是纯 base64
      s = s.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
      return s;
    },

    async readText(path) {
      const r = await Bridge.wc.ext.readFile(this._t(), path, 'utf8');
      return (r && r.content) || '';
    },

    /** 用原生下载把 URL 文件直接落到 SAF 目录（不经过 base64，最可靠） */
    async downloadTo(path, url) {
      if (!Bridge.wc || !Bridge.wc.download || !Bridge.wc.download.download) {
        throw new Error('当前版本无下载能力');
      }
      const dir = parentOf(path);
      if (dir) await this.ensureDir(dir);
      const r = await Bridge.wc.download.download(url, this._t(), path);
      if (r && r.ok === false) throw new Error(r.error || '下载失败');
      return r;
    },

    async writeB64(path, b64) {
      await this.ensureDir(parentOf(path));
      return Bridge.wc.ext.writeFile(this._t(), path, b64, 'base64');
    },

    async writeText(path, text) {
      await this.ensureDir(parentOf(path));
      return Bridge.wc.ext.writeFile(this._t(), path, text, 'utf8');
    },

    async mkdir(path) {
      const t = this._t();
      const r = Bridge.wc.ext.mkdir(t, path);
      if (r && r.ok === false) throw new Error(r.error || '创建文件夹失败');
      return r;
    },

    async ensureDir(dir) {
      if (!dir) return;
      const segs = String(dir).split('/').filter(Boolean);
      let cur = '';
      for (const s of segs) {
        cur = cur ? cur + '/' + s : s;
        if (await this.exists(cur)) continue;
        try { await this.mkdir(cur); } catch (e) {
          // 可能是已存在（并发/误报），再确认一次
          if (!(await this.exists(cur))) throw e;
        }
      }
    },

    async zip(source, target) {
      const r = await Bridge.wc.ext.zip(this._t(), source, target);
      if (r && r.ok === false) throw new Error(r.error || '压缩失败');
      return r;
    },

    async remove(path) {
      try {
        const r = await Bridge.wc.ext.delete(this._t(), path);
        return !!(r && r.ok);
      } catch (e) { return false; }
    },

    async rename(from, to) {
      await this.ensureDir(parentOf(to));
      return Bridge.wc.ext.move(this._t(), from, to);
    },
  };

  function parentOf(p) {
    const i = String(p).lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, i);
  }
  function baseName(p) {
    const i = String(p).lastIndexOf('/');
    return i < 0 ? p : p.slice(i + 1);
  }
  function extName(p) {
    const b = baseName(p);
    const i = b.lastIndexOf('.');
    return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
  }
  /** mtime 归一化为秒 */
  function toSec(m) {
    m = Number(m) || 0;
    if (m > 1e12) m = Math.floor(m / 1000);
    return m;
  }

  /* ---------- 应用私有目录（MYSQL 数据 / 配置 用，无需选择目录） ---------- */  const FSP = {
    _w() {
      if (!Bridge.wc || !Bridge.wc.fs) throw new Error('原生桥未就绪');
      return Bridge.wc.fs;
    },
    async list(dir) {
      const r = await this._w().list(dir || '');
      if (r && r.ok === false) throw new Error(r.error || '读取失败');
      return (r && r.items) || [];
    },
    async exists(p) {
      const r = this._w().exists(p);
      return !!(r && r.exists);
    },
    async stat(p) {
      const r = this._w().stat(p);
      return r || { exists: false };
    },
    async readText(p) {
      const r = await this._w().readFile(p, 'utf8');
      return (r && r.content) || '';
    },
    async writeText(p, text) {
      const dir = parentOf(p);
      if (dir) await this.ensureDir(dir);
      return this._w().writeFile(p, text, 'utf8');
    },
    async mkdir(d) { try { this._w().mkdir(d); } catch (e) { /* 已存在 */ } },
    async ensureDir(dir) {
      if (!dir) return;
      const segs = String(dir).split('/').filter(Boolean);
      let cur = '';
      for (const s of segs) {
        cur = cur ? cur + '/' + s : s;
        if (!(await this.exists(cur))) await this.mkdir(cur);
      }
    },
    async remove(p) { try { const r = await this._w().delete(p); return !!(r && r.ok); } catch (e) { return false; } },
    async zip(source, target) {
      const r = await this._w().zip(source, target);
      if (r && r.ok === false) throw new Error(r.error || '压缩失败');
      return r;
    },
  };

  global.Bridge = Bridge;
  global.FS = FS;
  global.FSP = FSP;
  global.$path = { parentOf, baseName, extName, toSec };
})(window);

/* ---------- 网络错误文案 ---------- */
function friendlyNetError(e) {
  const m = String((e && e.message) || e || '');
  if (/Unable to resolve host|UnknownHost|No address associated|EAI_NODATA|nodename nor servname/i.test(m)) {
    return '无法连接服务器：域名解析失败（pp5.xuu8t6.cn）\n请检查手机网络 / 切换 WiFi 或数据网络后重试';
  }
  if (/timeout|timed out|Timeout/i.test(m)) return '连接服务器超时，请检查网络后重试';
  if (/Failed to connect|ECONNREFUSED|Connection refused/i.test(m)) return '连接服务器被拒绝，服务器可能正在维护';
  if (/Network is unreachable|No route to host|ENETUNREACH/i.test(m)) return '手机当前没有可用网络';
  if (/SSL|certificate/i.test(m)) return 'HTTPS 证书校验失败';
  return m || '网络请求失败';
}
