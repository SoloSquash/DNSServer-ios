/* lan.js —— 局域网文件通道（WebSocket 服务端） */
(function (global) {
  'use strict';

  const Lan = {
    running: false,
    port: 21,
    addr: '0.0.0.0',
    addresses: [],
    token: '',
    lastError: '',
    onState: null,

    supported() {
      return !!(window.webcat && window.webcat.socket);
    },

    /**
     * 依次尝试：用户端口 → 2121 → 8080 → 3000 → 随机(0)
     * 全部失败时把每个端口的原始错误汇总抛出，便于定位
     */
    async start(port, token) {
      if (!this.supported()) {
        throw new Error('当前打包没有网络能力（webcat.socket 不可用），请确认已勾选网络权限');
      }
      try { if (this.running) await this.stop(); } catch (e) { /* ignore */ }

      if (token) this.token = String(token);
      if (!this.token) this.token = Math.random().toString(36).slice(2, 10);

      const want = Number(port) || 21;
      const list = [];
      [want, 2121, 8080, 3000, 0].forEach((p) => { if (list.indexOf(p) < 0) list.push(p); });

      const errs = [];
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        try {
          const r = await window.webcat.socket.start({ port: p, token: this.token });
          if (!r || r.ok === false) throw new Error((r && r.error) || '原生返回失败');
          this.running = true;
          this.port = r.port || p;
          this.addresses = (r.addresses || []).filter((a) => a && a !== '0.0.0.0' && a !== '127.0.0.1');
          this.addr = this.addresses.length
            ? 'ws://' + this.addresses[0] + ':' + this.port
            : '0.0.0.0';
          this.lastError = '';
          this.onState && this.onState(this.addr);
          return this.addr;
        } catch (e) {
          errs.push((p === 0 ? '随机端口' : '端口 ' + p) + ' → ' + ((e && e.message) || e));
          try { await window.webcat.socket.stop(); } catch (e2) { /* ignore */ }
        }
      }

      this.lastError = errs.join('\n');
      const err = new Error('局域网通道启动失败（所有端口都无法监听）\n' + this.lastError);
      err.detail = this.lastError;
      throw err;
    },

    async stop() {
      try { if (this.supported()) await window.webcat.socket.stop(); } catch (e) { /* ignore */ }
      this.running = false;
      this.addresses = [];
      this.addr = '0.0.0.0';
      this.onState && this.onState(this.addr);
    },

    url() { return this.running ? this.addr : '0.0.0.0'; },
    key() { return this.token; },

    /** 诊断信息（给「工具 → 接口状态」用） */
    status() {
      if (!this.supported()) return '不支持 socket';
      try {
        const s = window.webcat.socket.status();
        return JSON.stringify(s);
      } catch (e) { return 'status 读取失败：' + e.message; }
    },
  };

  global.Lan = Lan;
})(window);
