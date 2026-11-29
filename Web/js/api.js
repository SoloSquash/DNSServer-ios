/* api.js —— 服务端接口（pp5.xuu8t6.cn/top/api.php） */
(function (global) {
  'use strict';

  const API = {
    // 换域名只改这里
    base: 'https://pp5.xuu8t6.cn/top/api.php',

    async call(ac, data, timeoutMs) {
      const body = await Bridge.post(this.base + '?ac=' + encodeURIComponent(ac), Object.assign({ ac }, data || {}), timeoutMs);
      let j;
      try { j = JSON.parse(body); } catch (e) { throw new Error('服务器返回异常'); }
      if (!j || !j.ok) {
        const err = new Error((j && j.error) || '请求失败');
        err.code = j && j.code;
        throw err;
      }
      return j;
    },

    ping() { return this.call('ping'); },
    register(username, password) { return this.call('register', { username, password }); },
    login(username, password) { return this.call('login', { username, password }); },

    beat(token) { return this.call('beat', { token }, 8000); },
    pending(token) { return this.call('pending', { token }, 15000); },
    manifest(token) { return this.call('manifest', { token }, 15000); },
    pull(token, paths) { return this.call('pull', { token, paths }, 40000); },
    push(token, files) { return this.call('push', { token, files }, 60000); },
    del(token, paths) { return this.call('delete', { token, paths }, 20000); },
    ack(token, paths) { return this.call('ack', { token, paths }, 20000); },
    log(token, lines) { return this.call('log', { token, lines: lines || 200 }, 20000); },
    clearLog(token) { return this.call('clearLog', { token }, 20000); },
    logout(token) { return this.call('logout', { token }, 15000); },
  };

  global.API = API;
})(window);
