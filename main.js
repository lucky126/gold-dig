/**
 * H5 入口：加载关卡 → 组平台适配（localStorage / 广告 mock / 文案）→ 启动。
 * 广告在 Web 调试时用 mockImpl；接 CrazyGames 时换成 crazyImpl(window.CrazyGames.SDK)。
 */
(function () {
  'use strict';

  var boot = document.getElementById('boot');

  function storage() {
    return {
      get: function (k) {
        try { return window.localStorage.getItem(k); } catch (e) { return null; }
      },
      set: function (k, v) {
        try { window.localStorage.setItem(k, v); } catch (e) { /* 无痕模式忽略 */ }
      }
    };
  }

  function pickLang() {
    if (window.__LANG__ === 'en' || window.__LANG__ === 'zh') return window.__LANG__;
    var q = new URLSearchParams(window.location.search).get('lang');
    if (q === 'en' || q === 'zh') return q;
    var nav = (navigator.language || 'zh').toLowerCase();
    return nav.indexOf('zh') === 0 ? 'zh' : 'en';
  }

  function loadLevels() {
    // 单文件构建（离线双击/index.html）会预置 window.__GOLD_DIG_LEVELS__
    if (window.__GOLD_DIG_LEVELS__) return Promise.resolve(window.__GOLD_DIG_LEVELS__);
    return fetch('levels.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('levels.json ' + r.status);
      return r.json();
    }).then(function (data) {
      return data.levels || data;
    });
  }

  // 选广告实现：有 CrazyGames SDK 就用真广告；标记 none 的包永远「看不了」；其余走 mock
  function pickAds(AdManager) {
    if (window.__ADS__ !== 'crazy') {
      return AdManager.mockImpl(window.__ADS__ !== 'none');
    }
    try {
      var sdk = window.CrazyGames && window.CrazyGames.SDK;
      if (sdk && typeof sdk.init === 'function') {
        var init = sdk.init();
        if (init && init.then) init.then(function () {}, function () {});
      }
      if (sdk && sdk.ad && typeof sdk.ad.requestAd === 'function') {
        return AdManager.crazyImpl(sdk);
      }
    } catch (e) {
      console.warn('[ads] CrazyGames SDK not ready, degrade', e);
    }
    return AdManager.mockImpl(false);
  }

  loadLevels().then(function (levels) {
    var AdManager = window.GoldDigAds || (window.GoldDigApi && window.GoldDigApi.ads);
    var manager = AdManager.createAdManager(pickAds(AdManager));

    var app = GoldDig.createApp(document.getElementById('game'), {
      storage: storage(),
      levels: levels,
      lang: pickLang(),
      theme: window.__THEME__ || new URLSearchParams(window.location.search).get('theme') || 'brutal',
      ads: manager,
      webAudio: function () {
        var AC = window.AudioContext || window.webkitAudioContext;
        try { return AC ? new AC() : null; } catch (e) { return null; }
      },
      webAudio: function () {
        var AC = window.AudioContext || window.webkitAudioContext;
        try { return AC ? new AC() : null; } catch (e) { return null; }
      },
      webAudio: function () {
        var AC = window.AudioContext || window.webkitAudioContext;
        try { return AC ? new AC() : null; } catch (e) { return null; }
      },
      // 只有平台要求（微信小游戏/国内合规）才出隐私同意层；网页版首屏即玩
      // 只有真的能放广告（配了 adUnit / 接了 AdMob）才为真
      canAds: window.__CAN_ADS__ === true,
      consent: !!window.__CONSENT__ || new URLSearchParams(window.location.search).get('consent') === '1'
    });
    app.mount();

    var qs = new URLSearchParams(window.location.search);
    var demoLevel = window.__LEVEL__ || qs.get('level');
    if (demoLevel) app.debugJump(Number(demoLevel));
    var slow = window.__SLOW__ || qs.get('slow');
    if (slow && app.setFxSpeed) app.setFxSpeed(Number(slow));
    var dig = window.__DIG__ || qs.get('dig');
    if (dig) app.debugDigPath(Number(dig));
    var demo = window.__DEMO__ || qs.get('demo');
    if (demo === 'win') app.debugWin();
    else if (demo === 'lose') app.debugLose();

    boot.classList.add('hide');
    window.__app = app;
  })['catch'](function (err) {
    boot.textContent = '加载失败：' + (err && err.message ? err.message : err);
    console.error(err);
  });
})();
