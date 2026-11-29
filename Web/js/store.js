/* store.js —— 本地状态持久化（账号 / 目录授权 / 同步基线） */
(function (global) {
  'use strict';

  const KEY = 'webcat_site_v1';
  const BASE_FILE = 'sync_state.json';

  const Store = {
    data: {
      token: '', username: '', url: '', handle: null, dirName: '',
      serverOn: false, ftpPort: 21, ftpUser: 'admin', ftpPass: '',
      theme: 'dark', autostart: false, wake: false,
      driveSlug: '', driveUrl: '', driveUser: '',
      drives: [], driveActive: '',
    },

    load() {
      try {
        const raw = localStorage.getItem(KEY);
        if (raw) Object.assign(this.data, JSON.parse(raw));
      } catch (e) { /* ignore */ }
      return this.data;
    },

    save(patch) {
      if (patch) Object.assign(this.data, patch);
      try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch (e) { /* ignore */ }
    },

    clear() {
      this.data = {
        token: '', username: '', url: '', handle: null, dirName: '',
        serverOn: false, ftpPort: 21, ftpUser: 'admin', ftpPass: '',
        theme: 'dark', autostart: false, wake: false,
        driveSlug: '', driveUrl: '', driveUser: '',
        drives: [], driveActive: '',
      };
      try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
    },

    /* -------- 同步基线（文件较多，存私有目录） -------- */
    async loadBaseline() {
      try {
        const r = await Bridge.wc.fs.readFile(BASE_FILE);
        const j = JSON.parse((r && r.content) || '{}');
        return (j && j.files) || {};
      } catch (e) { return {}; }
    },

    async saveBaseline(files) {
      try {
        await Bridge.wc.fs.writeFile(BASE_FILE, JSON.stringify({ files, at: Date.now() }));
      } catch (e) { /* 忽略 */ }
    },

    async clearBaseline() {
      try { await Bridge.wc.fs.writeFile(BASE_FILE, '{"files":{}}'); } catch (e) { /* ignore */ }
    },
  };

  global.Store = Store;
})(window);
