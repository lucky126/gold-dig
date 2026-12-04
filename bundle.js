/* 由 tools/bundle.py 生成，别手改。源码在 game/src/ */
(function () {
  var M = {}, C = {};
  function req(id) {
    if (C[id]) return C[id].exports;
    var m = { exports: {} };
    C[id] = m;
    if (!M[id]) throw new Error('module not found: ' + id);
    M[id](m, m.exports, req);
    return m.exports;
  }

M['core/rules.js'] = function (module, exports, require) {
/**
 * 《这一铲见矿》规则内核（纯逻辑，不碰 DOM / Canvas）
 * 规则版本 ruleVersion 1.0.0，对应《无限关卡与宝箱设计-v0.3》R1–R8。
 *
 * 约定：
 *  - 数字 = 周围八格的**原始**矿块数（挖走的金仍然算，所以 digits 是静态的）
 *  - 一铲一次：挖土、挖矿、炸雷都扣一铲
 *  - 挖到 0 会成片展开（只展开数字 0，矿格不会被展开）
 *  - 挖齐所有矿即胜；铲子归零且没挖齐即负
 *  - 标记不消耗铲子
 * 语法：CommonJS + ES2017（本机 node v10 不支持可选链/空值合并/class fields）
 */
'use strict';

var RULES_VERSION = '1.0.0';

/** 预计算 n×n 棋盘的邻格表，返回 [Array(n*n) of number[]] */
function buildNeighbors(n) {
  var out = [];
  for (var r = 0; r < n; r++) {
    for (var c = 0; c < n; c++) {
      var list = [];
      for (var dr = -1; dr <= 1; dr++) {
        for (var dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          var rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
          list.push(rr * n + cc);
        }
      }
      out.push(list);
    }
  }
  return out;
}

/** 由矿块坐标算出每格的数字 */
function digitsFor(n, gold) {
  var neigh = buildNeighbors(n);
  var digits = new Array(n * n);
  var isGold = new Array(n * n);
  var i;
  for (i = 0; i < n * n; i++) { digits[i] = 0; isGold[i] = false; }
  for (i = 0; i < gold.length; i++) isGold[gold[i]] = true;
  for (i = 0; i < gold.length; i++) {
    var g = gold[i];
    var list = neigh[g];
    for (var k = 0; k < list.length; k++) digits[list[k]]++;
  }
  return digits;
}

function toSet(sorted) {
  var s = {};
  for (var i = 0; i < sorted.length; i++) s[sorted[i]] = true;
  return s;
}

function setSize(obj) {
  var c = 0;
  for (var k in obj) if (Object.prototype.hasOwnProperty.call(obj, k)) c++;
  return c;
}

/**
 * 开一局。
 * level: { id, n, budget, gold: number[], clues: number[], digits: {i: v} }
 * 客户端不要自己算 digits，用关卡里下发的 digits（保持与服务端/生成器一致）
 */
function createGame(level) {
  var n = level.n;
  var digits = new Array(n * n);
  for (var i = 0; i < n * n; i++) digits[i] = -1;
  var key;
  for (key in level.digits) {
    if (Object.prototype.hasOwnProperty.call(level.digits, key)) digits[Number(key)] = level.digits[key];
  }
  // 没下发 digits 的格子用矿块推算（每日关/调试用）
  if (level.digits === undefined) digits = digitsFor(n, level.gold);

  var game = {
    ruleVersion: RULES_VERSION,
    levelId: level.id,
    n: n,
    digits: digits,
    goldSet: toSet(level.gold),
    goldTotal: level.gold.length,
    budget: level.budget,
    limit: level.budget,      // 本局实际铲数（用备用铲会 +1）
    digsLeft: level.budget,
    digsUsed: 0,
    open: {},                 // 已挖开的土（不含金）
    found: {},                // 已挖到的金
    flags: {},                // 标记
    bombs: 0,
    spareUsed: false,
    status: 'playing',        // playing | won | lost
    lastEvents: []
  };
  // 开局线索：只揭数字，不扩散（R2）
  for (var c = 0; c < level.clues.length; c++) {
    var cell = level.clues[c];
    if (!game.goldSet[cell]) game.open[cell] = true;
  }
  return game;
}

function isOpen(game, i) { return game.open[i] === true; }
function isFound(game, i) { return game.found[i] === true; }
function isFlagged(game, i) { return game.flags[i] === true; }
function isGold(game, i) { return game.goldSet[i] === true; }

/** 从零格成片展开：只展开数字 0 的连通区，以及它的数字边界；矿格不展开 */
function expandZeros(game, start) {
  var neigh = buildNeighbors(game.n);
  var queue = [start];
  var seen = {};
  seen[start] = true;
  var opened = [];
  while (queue.length) {
    var cell = queue.shift();
    var list = neigh[cell];
    for (var k = 0; k < list.length; k++) {
      var nb = list[k];
      if (seen[nb]) continue;
      seen[nb] = true;
      if (isGold(game, nb) || isFound(game, nb)) continue;   // 金不展开
      if (game.open[nb]) continue;
      game.open[nb] = true;
      opened.push(nb);
      if (game.digits[nb] === 0) queue.push(nb);
    }
  }
  return opened;
}

/**
 * 挖一格。
 * 返回 { ok, kind: 'gold'|'dirt'|'zero'|'invalid', reason, opened: number[], won, lost }
 */
function dig(game, i) {
  var events = { ok: false, kind: 'invalid', reason: '', opened: [], won: false, lost: false };
  if (game.status !== 'playing') { events.reason = 'game-over'; return events; }
  if (i < 0 || i >= game.n * game.n) { events.reason = 'out-of-range'; return events; }
  if (isOpen(game, i) || isFound(game, i)) { events.reason = 'already'; return events; }
  if (game.digsLeft <= 0) { events.reason = 'no-shovels'; return events; }

  game.digsLeft--;
  game.digsUsed++;
  events.ok = true;

  if (isGold(game, i)) {
    game.found[i] = true;
    events.kind = 'gold';
    if (setSize(game.found) >= game.goldTotal) {
      game.status = 'won';
      events.won = true;
    }
  } else {
    game.open[i] = true;
    events.kind = game.digits[i] === 0 ? 'zero' : 'dirt';
    if (game.digits[i] === 0) {
      events.opened = expandZeros(game, i);
    }
  }

  if (game.status === 'playing' && game.digsLeft <= 0) {
    game.status = 'lost';
    events.lost = true;
  }
  return events;
}

/**
 * 探矿雷：揭 3×3 数字，照收矿，0 格不向爆区外扩散；消耗一铲（R7）
 * 铲数为 0 时不能用（与"再来一铲"不冲突）
 */
function bomb(game, i) {
  var events = { ok: false, kind: 'invalid', reason: '', opened: [], won: false, lost: false };
  if (game.status !== 'playing') { events.reason = 'game-over'; return events; }
  if (game.bombs <= 0) { events.reason = 'no-bombs'; return events; }
  if (game.digsLeft <= 0) { events.reason = 'no-shovels'; return events; }
  if (i < 0 || i >= game.n * game.n) { events.reason = 'out-of-range'; return events; }

  game.digsLeft--;
  game.digsUsed++;
  game.bombs--;
  events.ok = true;
  events.kind = 'bomb';

  var n = game.n;
  var r0 = Math.floor(i / n), c0 = i % n;
  for (var r = r0 - 1; r <= r0 + 1; r++) {
    for (var c = c0 - 1; c <= c0 + 1; c++) {
      if (r < 0 || c < 0 || r >= n || c >= n) continue;
      var cell = r * n + c;
      if (isGold(game, cell)) {
        if (!isFound(game, cell)) { game.found[cell] = true; events.opened.push(cell); }
      } else if (!isOpen(game, cell)) {
        game.open[cell] = true;
        events.opened.push(cell);
      }
    }
  }
  if (setSize(game.found) >= game.goldTotal) {
    game.status = 'won';
    events.won = true;
  } else if (game.digsLeft <= 0) {
    game.status = 'lost';
    events.lost = true;
  }
  return events;
}

/** 用一把备用铲：开局预算 +1，只能在本局用一次（R6） */
function useSpareShovel(game) {
  if (game.status !== 'playing') return { ok: false, reason: 'game-over' };
  if (game.spareUsed) return { ok: false, reason: 'already-used' };
  game.spareUsed = true;
  game.limit += 1;
  game.digsLeft += 1;
  return { ok: true, limit: game.limit, digsLeft: game.digsLeft };
}

/** 标记 / 取消标记，不消耗铲子（R5） */
function toggleFlag(game, i) {
  if (game.status !== 'playing') return { ok: false, reason: 'game-over' };
  if (isOpen(game, i) || isFound(game, i)) return { ok: false, reason: 'revealed' };
  if (game.flags[i]) delete game.flags[i];
  else game.flags[i] = true;
  return { ok: true, flagged: game.flags[i] === true };
}

/** 状态指纹：撤销测试用（同一局面必须得到同一串） */
function stateHash(game) {
  var keys = ['open', 'found', 'flags'];
  var parts = [];
  for (var k = 0; k < keys.length; k++) {
    var bag = game[keys[k]];
    var list = [];
    for (var key in bag) if (Object.prototype.hasOwnProperty.call(bag, key)) list.push(key);
    list.sort(function (a, b) { return a - b; });
    parts.push(list.join(','));
  }
  return parts.join('|') + '#' + game.digsLeft + '/' + game.digsUsed + '/' +
    game.bombs + '/' + (game.spareUsed ? 1 : 0) + '/' + game.status;
}

/** 把 snapshot() 原地写回 game —— 撤销一步（R4 的配套：误点可回退，不算重开） */
function restoreFrom(game, snap) {
  var i;
  game.digsLeft = snap.digsLeft;
  game.digsUsed = snap.digsUsed;
  game.limit = snap.limit;
  game.status = snap.status;
  game.bombs = snap.bombs;
  game.spareUsed = snap.spareUsed;
  game.open = {};
  game.found = {};
  game.flags = {};
  for (i = 0; i < snap.open.length; i++) game.open[snap.open[i]] = true;
  for (i = 0; i < snap.found.length; i++) game.found[snap.found[i]] = true;
  for (i = 0; i < snap.flags.length; i++) game.flags[snap.flags[i]] = true;
  return game;
}

/** 只读快照，给渲染层与存档用 */
function snapshot(game) {
  return {
    levelId: game.levelId,
    ruleVersion: game.ruleVersion,
    digsLeft: game.digsLeft,
    digsUsed: game.digsUsed,
    limit: game.limit,
    status: game.status,
    found: Object.keys(game.found).map(Number).sort(function (a, b) { return a - b; }),
    open: Object.keys(game.open).map(Number).sort(function (a, b) { return a - b; }),
    flags: Object.keys(game.flags).map(Number).sort(function (a, b) { return a - b; }),
    bombs: game.bombs,
    spareUsed: game.spareUsed,
    progress: setSize(game.found) + '/' + game.goldTotal
  };
}

/**
 * 用见证路径复盘一关（跑批校验用）：每步都必须合法，且预算内挖齐。
 * path: [["gold"|"probe", cell], ...]
 */
function replayPath(level, path) {
  var game = createGame(level);
  var steps = [];
  for (var i = 0; i < path.length; i++) {
    var cell = path[i][1];
    var ev = dig(game, cell);
    steps.push({ cell: cell, ok: ev.ok, kind: ev.kind, reason: ev.reason });
    if (!ev.ok) return { ok: false, at: i, reason: ev.reason, steps: steps };
    if (game.status === 'won') {
      return { ok: true, wonAt: i + 1, digsUsed: game.digsUsed, steps: steps };
    }
  }
  return { ok: false, at: path.length, reason: game.status, steps: steps };
}

/** 候选解统计用的辅助：某格在金/土里的判定 */
function classify(game, i) {
  if (isGold(game, i)) return 'gold';
  if (game.digits[i] === 0) return 'zero';
  return 'dirt';
}

module.exports = {
  RULES_VERSION: RULES_VERSION,
  buildNeighbors: buildNeighbors,
  digitsFor: digitsFor,
  createGame: createGame,
  dig: dig,
  bomb: bomb,
  useSpareShovel: useSpareShovel,
  toggleFlag: toggleFlag,
  snapshot: snapshot,
  stateHash: stateHash,
  restoreFrom: restoreFrom,
  replayPath: replayPath,
  classify: classify,
  isGold: isGold,
  isOpen: isOpen,
  isFound: isFound,
  isFlagged: isFlagged
};

};

M['core/save.js'] = function (module, exports, require) {
/**
 * 存档：schema + 迁移 + 跨端 storage 适配（wx.getStorageSync / localStorage / 内存）
 * 纯广告形态，不记任何身份信息，符合最小化收集原则。
 */
'use strict';

var SAVE_KEY = 'golddig.save.v1';
var SAVE_VERSION = 1;
var ITEM_CAP = 3;

function defaultSave() {
  return {
    v: SAVE_VERSION,
    ruleVersion: '1.0.0',
    updatedAt: 0,
    progress: { maxLevel: 1, currentLevel: 1 },
    stats: { played: 0, wins: 0, losses: 0, streak: 0, lastPlayDay: '', bestLevel: 1 },
    inventory: { shovel: 0, bomb: 0 },
    boxes: {},                 // { "<levelId>": "shovel" | "bomb" } 已开过就永久只发一次
    settings: { sound: true, lang: 'zh', consent: false },
    hintUsed: {}               // { "<levelId>": true } 每关一次免费提示
  };
}

/** 迁移：老版本存档补齐字段，永远返回一个可用的存档对象 */
function migrate(raw) {
  var base = defaultSave();
  if (!raw || typeof raw !== 'object') return base;

  // 深拷贝一份默认值，再把存档里的字段盖上去（两层对象逐字段合并）
  var out = JSON.parse(JSON.stringify(base));
  for (var k in base) {
    if (!Object.prototype.hasOwnProperty.call(base, k)) continue;
    if (!Object.prototype.hasOwnProperty.call(raw, k)) continue;
    var isPlan = Object.prototype.toString.call(base[k]) === '[object Object]';
    if (isPlan && raw[k] && typeof raw[k] === 'object') {
      for (var f in base[k]) {
        if (Object.prototype.hasOwnProperty.call(raw[k], f)) out[k][f] = raw[k][f];
      }
    } else {
      out[k] = raw[k];
    }
  }
  out.v = SAVE_VERSION;
  return out;
}

/** storage 适配：{ get(key) -> string|null, set(key, value) } */
function createStore(storage) {
  return {
    load: function () {
      try {
        var txt = storage.get(SAVE_KEY);
        if (!txt) return defaultSave();
        return migrate(JSON.parse(txt));
      } catch (e) {
        return defaultSave();
      }
    },
    save: function (data) {
      data.updatedAt = Date.now();
      storage.set(SAVE_KEY, JSON.stringify(data));
      return data;
    },
    clear: function () { storage.set(SAVE_KEY, ''); }
  };
}

/* ---------- 业务规则：道具 / 宝箱 / 连签 ---------- */

function addItem(save, item, count) {
  var n = count === undefined ? 1 : count;
  var cur = save.inventory[item] || 0;
  var next = Math.min(ITEM_CAP, cur + n);
  save.inventory[item] = next;
  return { added: next - cur, capped: next >= ITEM_CAP, total: next };
}

/** 开箱：同一关同一箱只发一次（防重复领取） */
function openBox(save, levelId, reward) {
  if (save.boxes[levelId]) {
    return { granted: false, reason: 'already-opened', reward: save.boxes[levelId] };
  }
  save.boxes[levelId] = reward;
  var res = addItem(save, reward, 1);
  return { granted: true, reward: reward, added: res.added, capped: res.capped };
}

/** 通关记账：推进关卡、连签、统计 */
function recordWin(save, levelId, today) {
  save.stats.wins += 1;
  save.stats.played += 1;
  save.progress.currentLevel = levelId + 1;
  save.progress.maxLevel = Math.max(save.progress.maxLevel, levelId + 1);
  save.stats.bestLevel = Math.max(save.stats.bestLevel, levelId);
  if (save.stats.lastPlayDay !== today) {
    var yest = save.stats.lastPlayDay;
    save.stats.lastPlayDay = today;
    save.stats.streak = isYesterday(yest, today) ? save.stats.streak + 1 : 1;
  }
  return save;
}

function recordLose(save) {
  save.stats.losses += 1;
  save.stats.played += 1;
  save.stats.streak = 0;
  return save;
}

function isYesterday(prev, today) {
  if (!prev) return false;
  var p = new Date(prev + 'T00:00:00Z').getTime();
  var t = new Date(today + 'T00:00:00Z').getTime();
  return (t - p) === 86400000;
}

/** 免费提示：每关一次 */
function takeHint(save, levelId) {
  if (save.hintUsed[levelId]) return false;
  save.hintUsed[levelId] = true;
  return true;
}

module.exports = {
  SAVE_KEY: SAVE_KEY,
  SAVE_VERSION: SAVE_VERSION,
  ITEM_CAP: ITEM_CAP,
  defaultSave: defaultSave,
  migrate: migrate,
  createStore: createStore,
  addItem: addItem,
  openBox: openBox,
  recordWin: recordWin,
  recordLose: recordLose,
  takeHint: takeHint
};

};

M['core/ads.js'] = function (module, exports, require) {
/**
 * 广告抽象层：一个接口，三种实现（微信流量主 / AdMob / CrazyGames）。
 * 频次控制写在策略层，实现层只负责「真的播一条广告」。
 *
 * 铁律（v0.6 §3）：
 *  1. 永远由玩家主动触发，不自动弹
 *  2. 失败页不弹插屏
 *  3. 单局激励 ≤ 2 次
 *  4. 每人每天激励 ≤ 8 次
 */
'use strict';

var PLACEMENTS = {
  FAIL_CONTINUE: 'fail_continue',     // 失败页：再来一铲（+2 铲，保留已挖）
  WIN_DOUBLE: 'win_double',           // 通关页：宝箱奖励 ×2
  HOME_ITEM: 'home_item',             // 首页：补一把备用铲
  HINT: 'hint',                       // 局内：免费提示用完后，看广告换一次
  INTERSTITIAL: 'interstitial'        // 插屏：每 5 关一次
};

function defaultPolicy() {
  return {
    dailyRewardedCap: 8,      // 每人每天激励视频上限
    runRewardedCap: 2,        // 单局激励上限
    interstitialEvery: 5,     // 每几关一次插屏
    interstitialMinGapMs: 180000, // 两条插屏至少隔 3 分钟
    noInterstitialOnFail: true
  };
}

/**
 * @param impl { showRewarded(placement), showInterstitial(placement) } 返回 Promise<boolean>
 * @param opts { policy, now(), today() }
 */
function createAdManager(impl, opts) {
  var policy = Object.assign(defaultPolicy(), (opts && opts.policy) || {});
  var now = (opts && opts.now) || function () { return Date.now(); };
  var today = (opts && opts.today) || function () { return new Date().toISOString().slice(0, 10); };

  var state = {
    day: today(),
    rewardedToday: 0,
    rewardedThisRun: 0,
    levelsSinceInterstitial: 0,
    lastInterstitialAt: 0,
    history: []           // [{at, placement, ok}] 便于上报与自测
  };

  function rollDay() {
    var d = today();
    if (d !== state.day) {
      state.day = d;
      state.rewardedToday = 0;
      state.rewardedThisRun = 0;
    }
  }

  function canShowRewarded(placement) {
    rollDay();
    if (state.rewardedToday >= policy.dailyRewardedCap) return { ok: false, reason: 'daily-cap' };
    if (state.rewardedThisRun >= policy.runRewardedCap) return { ok: false, reason: 'run-cap' };
    // 某些位置一天只能领一次，由业务层判断，这里不做
    return { ok: true, remainingToday: policy.dailyRewardedCap - state.rewardedToday };
  }

  function showRewarded(placement) {
    var gate = canShowRewarded(placement);
    if (!gate.ok) return Promise.resolve({ shown: false, rewarded: false, reason: gate.reason });
    return Promise.resolve(impl.showRewarded(placement)).then(function (rewarded) {
      if (rewarded) {
        state.rewardedToday += 1;
        state.rewardedThisRun += 1;
      }
      state.history.push({ at: now(), placement: placement, rewarded: !!rewarded, kind: 'rewarded' });
      return { shown: true, rewarded: !!rewarded, reason: rewarded ? '' : 'user-skipped' };
    })['catch'](function (err) {
      state.history.push({ at: now(), placement: placement, rewarded: false, kind: 'rewarded', error: String(err) });
      return { shown: false, rewarded: false, reason: 'sdk-error' };
    });
  }

  function canShowInterstitial() {
    rollDay();
    if (state.levelsSinceInterstitial < policy.interstitialEvery) return { ok: false, reason: 'too-soon' };
    if (now() - state.lastInterstitialAt < policy.interstitialMinGapMs) return { ok: false, reason: 'min-gap' };
    return { ok: true };
  }

  function showInterstitial(placement) {
    var gate = canShowInterstitial();
    if (!gate.ok) return Promise.resolve({ shown: false, reason: gate.reason });
    state.levelsSinceInterstitial = 0;
    state.lastInterstitialAt = now();
    return Promise.resolve(impl.showInterstitial(placement || PLACEMENTS.INTERSTITIAL))
      .then(function (shown) {
        state.history.push({ at: now(), placement: placement, rewarded: false, kind: 'interstitial', shown: !!shown });
        return { shown: !!shown, reason: shown ? '' : 'not-filled' };
      })['catch'](function (err) {
        state.history.push({ at: now(), placement: placement, kind: 'interstitial', error: String(err) });
        return { shown: false, reason: 'sdk-error' };
      });
  }

  /** 一局结束：推进插屏计数、重置单局激励上限 */
  function onLevelEnd(result) {
    state.rewardedThisRun = 0;
    if (result && result === 'win') state.levelsSinceInterstitial += 1;
    // 失败不累加插屏计数：失败页永远不弹插屏
  }

  function stats() {
    return {
      day: state.day,
      rewardedToday: state.rewardedToday,
      rewardedThisRun: state.rewardedThisRun,
      levelsSinceInterstitial: state.levelsSinceInterstitial,
      history: state.history.slice(-50)
    };
  }

  return {
    PLACEMENTS: PLACEMENTS,
    policy: policy,
    canShowRewarded: canShowRewarded,
    showRewarded: showRewarded,
    canShowInterstitial: canShowInterstitial,
    showInterstitial: showInterstitial,
    onLevelEnd: onLevelEnd,
    stats: stats
  };
}

/* ---------- 三种实现 ---------- */

/** 微信小游戏：wx.createRewardedVideoAd / wx.createInterstitialAd（真实接入时填 appid + 广告位） */
function wechatImpl(adUnits) {
  return {
    showRewarded: function (placement) {
      return new Promise(function (resolve, reject) {
        var ad = wx.createRewardedVideoAd({ adUnitId: adUnits[placement] || adUnits.rewarded });
        var done = false;
        ad.onClose(function (res) {
          if (done) return;
          done = true;
          resolve(!!(res && res.isEnded));
        });
        ad.onError(function (err) { if (!done) { done = true; reject(err); } });
        ad.show()['catch'](function () { return ad.load().then(function () { return ad.show(); }); });
      });
    },
    showInterstitial: function () {
      return new Promise(function (resolve) {
        if (!wx.createInterstitialAd) return resolve(false);
        var ad = wx.createInterstitialAd({ adUnitId: adUnits.interstitial });
        ad.onError(function () { resolve(false); });
        ad.show().then(function () { resolve(true); })['catch'](function () { resolve(false); });
      });
    }
  };
}

/** CrazyGames：SDK 的 midgame（插屏）/ rewarded（激励） */
function crazyImpl(sdk) {
  function request(kind) {
    return new Promise(function (resolve) {
      try {
        if (!sdk || !sdk.ad || typeof sdk.ad.requestAd !== 'function') return resolve(false);
        var p = sdk.ad.requestAd(kind, {
          adStarted: function () {},
          adFinished: function () { resolve(true); },
          adError: function () { resolve(false); }
        });
        if (p && p.then) {
          p.then(function () { resolve(true); })['catch'](function () { resolve(false); });
        }
      } catch (e) {
        resolve(false);
      }
    });
  }
  return {
    showRewarded: function () { return request('rewarded'); },
    showInterstitial: function () { return request('midgame'); }
  };
}

/** local debug: log only, always "rewarded" */
function mockImpl(log) {
  return {
    showRewarded: function (placement) {
      if (log) console.log('[ad:mock] rewarded ' + placement);
      return Promise.resolve(true);
    },
    showInterstitial: function (placement) {
      if (log) console.log('[ad:mock] interstitial ' + placement);
      return Promise.resolve(true);
    }
  };
}

module.exports = {
  PLACEMENTS: PLACEMENTS,
  defaultPolicy: defaultPolicy,
  createAdManager: createAdManager,
  wechatImpl: wechatImpl,
  crazyImpl: crazyImpl,
  mockImpl: mockImpl
};

};

M['core/i18n.js'] = function (module, exports, require) {
/**
 * 文案表：中文（首发）/ 英文（CrazyGames + Google Play）。
 * 只用两级 key，扁平结构，方便替换与校对。
 */
'use strict';

var STRINGS = {
  zh: {
    title: '这一铲有矿',
    consentTitle: '开始之前',
    consentTag: '隐私',
    consentBody: '本游戏不收集你的个人信息，也不上传任何数据。\n进度和道具只存在这台设备上。\n广告由平台提供，可能会有 15–30 秒视频。',
    consentPolicy: '详细条款见商店页的《隐私政策》',
    consentOk: '同意并开始',

    levelTitle: '第 {n} 关',
    levelMeta: '{s}×{s} · {g} 块矿',
    startMeta: '第 {n} 关 · {s}×{s} · {b} 铲',
    heroAccent: '见矿',
    subtitle: '不靠猜 · 每关都有解',
    hero1: '铲子有限',
    hero2: '这一铲见矿',
    heroDesc: '数字是土里说出来的话。挖到矿之前，先算清楚哪一铲不会白费。',
    start: '开始挖掘',
    continueLevel: '继续 · 第 {n} 关',
    next: '下一关',
    again: '再来一次',
    home: '回首页',
    streak: '连续 {days} 天 · 最高第 {best} 关',
    daily: '每日一关',
    tabDig: '挖掘',
    tabBook: '图鉴',
    tabLog: '记录',
    hudLeft: '剩余铲子',
    hudFound: '已挖到',
    hudTime: '用时',
    ruleLine: '数字 = 周围八格的矿块数，挖走的也算',
    tipHint: '提示',
    tipHintFree: '免费 1 次',
    tipFlag: '标记',
    tipFlagFree: '不消耗铲子',
    tipUndo: '撤销',
    tipUndoFree: '退回上一铲',
    tipUndoEmpty: '还没挖',
    tipAdBadge: '看广告',
    toastUndoEmpty: '没有可以撤销的一铲',
    tipRule: '规则',
    winTitle: '{k} 块到手',
    winDesc: '这一关没有猜，你算穿了它',
    winShovel: '剩余铲子',
    winTime: '用时',
    winBox: '开出的宝箱',
    loseTitle: '还差 {n} 块矿',
    loseDesc: '铲子用完了 · 这一关不是运气问题',
    loseSolution: '这一关的解法',
    loseUsed: '你用了',
    loseGamble: '可以再赌一次的地方',
    loseGambleVal: '右下 {n} 格',
    loseShovels: '{a} 铲（含 {b} 次探土）',
    loseUsedVal: '{a} 铲 · 空了 {b} 次',
    revive: '再来一铲',
    reviveSub: '15 秒广告 · +2 铲',
    restart: '重开本关（换布局，道具不退）',
    restartNote: '重开是新的随机布局；想背答案的话，关卡编号和种子对不上。',
    adDouble: '看广告 ×2',
    inventoryFull: '已满',
    boxShovel: '备用铲',
    boxBomb: '探矿雷',
    boxGot: '已入库存',
    noShovel: '铲子不够了',
    ruleTitle: '规则',
    rule1: '数字 = 周围八格的矿块数（挖走的也算）',
    rule2: '一铲一次：挖土、挖矿、用雷都扣一铲',
    rule3: '挖到 0 会成片展开，矿格不会被展开',
    rule4: '挖齐所有矿即胜；铲子归零还没挖齐即负',
    rule5: '标记不消耗铲子，随时可以取消',
    rule6: '探矿雷：揭 3×3 的数字，金照收，0 格不向外扩散',
    close: '知道了',
    toastDaily: '每日一关 · {d}',
    toastFlagOn: '标记模式：点格子放旗',
    toastFlagOff: '标记模式已关闭',
    toastTodo: '这个页面还没做，先把 1000 关玩通',
    toastAdDailyCap: '今天的广告提示用完了，明天再来',
    toastAdSkipped: '广告没看完',
    toastPathEnd: '这一关的路径走完了',
    toastHintAt: '提示：试试这一格（{n} 步通关）',
    toastAdRetry: '广告没看完，再试一次？',
    toastRevived: '+2 铲，已挖的都在',
    toastBoxDouble: '宝箱奖励 ×2',
    toastAlreadyOpen: '这格已经挖开了',
    tipWatchingAd: '看广告',
    tipFree: '免费 1 次',
    nextSub: '第 {n} 关',
    confirmTitle: '确定吗？',
    confirmRestart: '重开会换一套布局，花掉的道具不退。',
    yes: '确定',
    no: '再想想'
  },
  en: {
    title: 'Gold Dig',
    consentTitle: 'Before you dig',
    consentTag: 'Privacy',
    consentBody: 'We collect nothing and upload nothing.\nProgress and items stay on this device.\nAds are served by the platform (15–30s videos).',
    consentPolicy: 'Full details: the Privacy Policy on the store page',
    consentOk: 'Agree and start',

    levelTitle: 'Level {n}',
    levelMeta: '{s}×{s} · {g} gold',
    startMeta: 'Level {n} · {s}×{s} · {b} shovels',
    heroAccent: 'gold',
    subtitle: 'No guessing · every level solvable',
    hero1: 'Shovels are few.',
    hero2: 'Dig where gold is.',
    heroDesc: 'The numbers speak from the dirt. Work out which scoop will not be wasted.',
    start: 'Start digging',
    continueLevel: 'Continue · Level {n}',
    next: 'Next level',
    again: 'Play again',
    home: 'Home',
    streak: '{days}-day streak · best level {best}',
    daily: 'Daily level',
    tabDig: 'Dig',
    tabBook: 'Gallery',
    tabLog: 'Stats',
    hudLeft: 'Shovels left',
    hudFound: 'Gold found',
    hudTime: 'Time',
    ruleLine: 'Numbers = gold in the 8 tiles around it',
    tipHint: 'Hint',
    tipHintFree: '1 free',
    tipFlag: 'Flag',
    tipFlagFree: 'costs nothing',
    tipUndo: 'Undo',
    tipUndoFree: 'Take one back',
    tipUndoEmpty: 'Nothing yet',
    tipAdBadge: 'Watch ad',
    toastUndoEmpty: 'Nothing to undo',
    tipRule: 'Rules',
    winTitle: '{k} nuggets!',
    winDesc: 'No guessing. You figured it out.',
    winShovel: 'Shovels left',
    winTime: 'Time',
    winBox: 'Chests opened',
    loseTitle: '{n} nugget short',
    loseDesc: 'Out of shovels — this was not bad luck',
    loseSolution: 'Optimal',
    loseUsed: 'You used',
    loseGamble: 'Where you could have gambled',
    loseGambleVal: '{n} cells',
    loseShovels: '{a} shovels ({b} probes)',
    loseUsedVal: '{a} shovels · {b} wasted',
    revive: 'One more scoop',
    reviveSub: '15s ad · +2 shovels',
    restart: 'Restart (new layout, items not refunded)',
    restartNote: 'Restart reshuffles the board, so memorising the old one will not help.',
    adDouble: 'Watch ad ×2',
    inventoryFull: 'Full',
    boxShovel: 'Spare shovel',
    boxBomb: 'Probe charge',
    boxGot: 'In inventory',
    noShovel: 'No shovels left',
    ruleTitle: 'Rules',
    rule1: 'Numbers = gold in the 8 neighbouring tiles (dug ones still count)',
    rule2: 'One scoop each: dirt, gold and probes all cost one',
    rule3: 'Digging a 0 opens the whole empty patch, gold never opens by itself',
    rule4: 'Find all the gold to win; run out of shovels first and you lose',
    rule5: 'Flags are free and can be removed any time',
    rule6: 'Probe: reveals a 3×3 patch of numbers, collects gold, never chains past it',
    close: 'Got it',
    toastDaily: 'Daily level \u00b7 {d}',
    toastFlagOn: 'Flag mode: tap to mark',
    toastFlagOff: 'Flag mode off',
    toastTodo: 'Not built yet \u2014 finish the 1000 levels first',
    toastAdDailyCap: 'Out of hint ads today, come back tomorrow',
    toastAdSkipped: 'Ad was not finished',
    toastPathEnd: 'That was the last step on the path',
    toastHintAt: 'Try this cell ({n} steps to clear)',
    toastAdRetry: 'Ad not finished, try again?',
    toastRevived: '+2 shovels, your digs stay',
    toastBoxDouble: 'Crate reward \u00d72',
    toastAlreadyOpen: 'Already dug',
    tipWatchingAd: 'Watch ad',
    tipFree: 'Free \u00d71',
    nextSub: 'Level {n}',
    confirmTitle: 'Sure?',
    confirmRestart: 'Restarting reshuffles the board. Items already spent are gone.',
    yes: 'Yes',
    no: 'Not yet'
  }
};

function t(lang, key, vars) {
  var table = STRINGS[lang] || STRINGS.zh;
  var s = table[key];
  if (s === undefined) s = STRINGS.zh[key] || key;
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, function (m, k) {
    return vars[k] === undefined ? m : String(vars[k]);
  });
}

module.exports = { STRINGS: STRINGS, t: t };

};

M['ui/ease.js'] = function (module, exports, require) {
/**
 * 缓动函数（t 0→1）。
 * 只放游戏里真用得上的几条，够用就好，别把整个 easing 库搬进来。
 */

function outCubic(t) { return 1 - Math.pow(1 - t, 3); }

function outBack(t) {
  var c1 = 1.70158;
  var c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function inOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function outElastic(t) {
  if (t === 0 || t === 1) return t;
  var c4 = (2 * Math.PI) / 3;
  return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * c4) + 1;
}

function clamp01(t) { return t < 0 ? 0 : (t > 1 ? 1 : t); }

module.exports = {
  outCubic: outCubic,
  outBack: outBack,
  inOutQuad: inOutQuad,
  outElastic: outElastic,
  clamp01: clamp01
};

};

M['ui/draw.js'] = function (module, exports, require) {
/**
 * 画布基元：主题、文字、圆角矩形、按钮、土块、矿块。
 * 设计坐标固定 375×812，渲染时整体缩放到真实屏幕。
 */
'use strict';

var THEME = {
  bg0: '#0b0806',
  bg1: '#120d09',
  bg2: '#1a120c',
  surface: 'rgba(255,225,180,0.045)',
  surface2: 'rgba(255,225,180,0.075)',
  line: 'rgba(255,214,160,0.14)',
  lineSoft: 'rgba(255,214,160,0.08)',
  gold: '#ffd27a',
  goldDeep: '#e0a536',
  goldSoft: '#f3e2bd',
  text: '#f6ead6',
  text2: '#d9c4a4',
  muted: '#9a8467',
  faint: '#6b5945',
  danger: '#e08a6a',
  teal: '#4ea9a4',
  dirtTop: '#3c2b1e',
  dirtBottom: '#241a12',
  dirtHi: 'rgba(255,220,170,0.10)',
  openTop: '#1b1410',
  openBottom: '#120d0a',
  openFill: '#1a130e',
  openStroke: 'rgba(0,0,0,0.55)',
  panel: '#1a120c',
  bgA: '#171009',
  bgB: '#100b07',
  bgC: '#080604',
  vignette: 'rgba(0,0,0,0.55)',
  surfaceFaint: 'rgba(255,225,180,0.04)',
  surface3: 'rgba(255,225,180,0.06)',
  accentSoft: 'rgba(255,210,122,0.14)',
  ghostFill: 'rgba(255,225,180,0.06)',
  goldA: '#ffe9b0',
  goldB: '#ffd27a',
  goldC: '#d99a2e',
  goldLine: 'rgba(120,72,12,0.55)',
  goldHi: 'rgba(255,255,235,0.75)',
  btnEdge: '#a06f22',
  btnA: '#ffd67f',
  btnB: '#eab04a',
  btnAPress: '#f0c469',
  btnBPress: '#d8a03a',
  btnInk: '#2a1c0d',
  btnInkSub: '#6b4a18',
  flag: '#9a8467',
  borderW: 1,
  shadow: 'none'
};

/** 三套配色：candy 奶油黏土 / blue 几何清蓝 / brutal 街机粗边 */
var THEMES = {
  candy: {
    bgA: '#fff8ec', bgB: '#fdf0dd', bgC: '#f8e6cc',
    panel: '#fffdf8', surface: 'rgba(255,255,255,0.92)', surface2: 'rgba(255,255,255,1)',
    surfaceFaint: 'rgba(255,244,226,0.85)', surface3: 'rgba(255,246,232,0.95)',
    line: 'rgba(120,90,50,0.20)', lineSoft: 'rgba(120,90,50,0.12)',
    gold: '#f3a92a', goldDeep: '#d2830f', goldSoft: '#8a5a1a',
    text: '#43301d', text2: '#6a5230', muted: '#8a7355', faint: '#f0e2c8',
    danger: '#e2603f', teal: '#2f9e8f',
    dirtTop: '#ffdfab', dirtBottom: '#f4b877', dirtHi: 'rgba(255,255,255,0.6)',
    openTop: '#ffffff', openBottom: '#fffaf1', openFill: '#fffdf8', openStroke: 'rgba(150,110,60,0.22)',
    accentSoft: 'rgba(243,169,42,0.16)', ghostFill: 'rgba(255,255,255,0.9)',
    goldA: '#ffe9b0', goldB: '#ffc93c', goldC: '#e8951a', goldLine: 'rgba(160,100,10,0.35)',
    goldHi: 'rgba(255,255,245,0.9)',
    btnEdge: '#e08a12', btnA: '#ffc247', btnB: '#f0a01f',
    btnAPress: '#f2b134', btnBPress: '#dd8f14', btnInk: '#3a2508', btnInkSub: '#7a5312',
    vignette: 'rgba(220,190,150,0.25)', flag: '#c2792a', borderW: 1, shadow: 'none'
  },
  blue: {
    bgA: '#ffffff', bgB: '#eef4ff', bgC: '#dfe9ff',
    panel: '#ffffff', surface: 'rgba(255,255,255,1)', surface2: '#f4f8ff',
    surfaceFaint: 'rgba(238,244,255,0.9)', surface3: 'rgba(232,240,255,0.95)',
    line: 'rgba(30,64,120,0.16)', lineSoft: 'rgba(30,64,120,0.09)',
    gold: '#e8a219', goldDeep: '#c07d05', goldSoft: '#5b6b86',
    text: '#0e1d33', text2: '#2b3d5e', muted: '#6b7c9b', faint: '#dfe8f7',
    danger: '#e23a2e', teal: '#00a3c4',
    dirtTop: '#dbe6fb', dirtBottom: '#c3d4f6', dirtHi: 'rgba(255,255,255,0.85)',
    openTop: '#ffffff', openBottom: '#f7faff', openFill: '#ffffff', openStroke: 'rgba(30,64,120,0.10)',
    accentSoft: 'rgba(0,110,255,0.10)', ghostFill: '#ffffff',
    goldA: '#ffe6a3', goldB: '#ffc53d', goldC: '#e2920f', goldLine: 'rgba(150,95,10,0.35)',
    goldHi: 'rgba(255,255,255,0.92)',
    btnEdge: '#0b46c8', btnA: '#2f6bff', btnB: '#1f4fd8',
    btnAPress: '#2a5ff0', btnBPress: '#1a44c2', btnInk: '#ffffff', btnInkSub: '#cfdcff',
    vignette: 'rgba(210,228,255,0.35)', flag: '#2f6bff', borderW: 1, shadow: 'none'
  },
  brutal: {
    bgA: '#fbf3e2', bgB: '#f6ebd6', bgC: '#efe1c8',
    panel: '#fffdf6', surface: '#fffdf6', surface2: '#fffaf0',
    surfaceFaint: '#fff8ea', surface3: '#fff6e4',
    line: '#14100c', lineSoft: 'rgba(20,16,12,0.35)',
    gold: '#f9a203', goldDeep: '#d97706', goldSoft: '#5b4a33',
    text: '#14100c', text2: '#3d3327', muted: '#6b5b45', faint: '#a89883',
    danger: '#e8401a', teal: '#17b3a3',
    dirtTop: '#ffdd93', dirtBottom: '#ffc75e', dirtHi: 'rgba(255,255,255,0.75)',
    openTop: '#fffdf6', openBottom: '#fffdf6', openFill: '#fffdf6', openStroke: 'rgba(20,16,12,0.55)',
    accentSoft: 'rgba(255,106,26,0.16)', ghostFill: '#fffdf6',
    goldA: '#ffe08a', goldB: '#ffbf1f', goldC: '#e08c00', goldLine: 'rgba(20,16,12,0.55)',
    goldHi: 'rgba(255,255,255,0.95)',
    btnEdge: '#14100c', btnA: '#ff7a2f', btnB: '#ff5f0d',
    btnAPress: '#f26a20', btnBPress: '#e85400', btnInk: '#14100c', btnInkSub: '#3a2410',
    vignette: 'rgba(230,200,150,0.30)', flag: '#e8401a', borderW: 2, shadow: 'hard'
  }
};

var themeName = 'candy';

function setTheme(name) {
  var preset = THEMES[name];
  if (!preset) return themeName;
  for (var k in preset) {
    if (Object.prototype.hasOwnProperty.call(preset, k)) THEME[k] = preset[k];
  }
  themeName = name;
  return themeName;
}

function getTheme() { return themeName; }

var FONT = '"PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,sans-serif';
var W = 375;
var H = 812;

function font(size, weight) {
  return (weight || 400) + ' ' + size + 'px ' + FONT;
}

function roundRect(ctx, x, y, w, h, r) {
  var rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function fillRound(ctx, x, y, w, h, r, fill) {
  if (THEME.shadow === 'hard') {
    roundRect(ctx, x + 3, y + 3, w, h, r);
    ctx.fillStyle = 'rgba(20,16,12,0.92)';
    ctx.fill();
  }
  roundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

function strokeRound(ctx, x, y, w, h, r, stroke, lw) {
  roundRect(ctx, x, y, w, h, r);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lw || THEME.borderW || 1;
  ctx.stroke();
}

function text(ctx, str, x, y, opt) {
  var o = opt || {};
  ctx.save();
  ctx.font = font(o.size || 14, o.weight || 400);
  ctx.fillStyle = o.color || THEME.text;
  ctx.textAlign = o.align || 'left';
  ctx.textBaseline = o.baseline || 'alphabetic';
  if (o.alpha !== undefined) ctx.globalAlpha = o.alpha;
  if (o.maxWidth) ctx.fillText(str, x, y, o.maxWidth);
  else ctx.fillText(str, x, y);
  ctx.restore();
}

function measure(ctx, str, size, weight) {
  ctx.save();
  ctx.font = font(size || 14, weight || 400);
  var w = ctx.measureText(str).width;
  ctx.restore();
  return w;
}

/** 按宽度断行（中文按字断，英文按空格） */
function wrap(ctx, str, maxW, size, weight) {
  var lines = [];
  var cur = '';
  var chars = str.split('');
  for (var i = 0; i < chars.length; i++) {
    var test = cur + chars[i];
    if (measure(ctx, test, size, weight) > maxW && cur.length) {
      lines.push(cur);
      cur = chars[i];
    } else {
      cur = test;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** 主按钮：金渐变 + 3px 暗边，按下时整体下沉 3px */
function button(ctx, b, pressed) {
  var dy = pressed ? 3 : 0;
  if (b.kind === 'ghost') {
    fillRound(ctx, b.x, b.y, b.w, b.h, b.r || 16, THEME.ghostFill);
    strokeRound(ctx, b.x, b.y, b.w, b.h, b.r || 16, THEME.line, 1);
    var labelY = b.y + b.h / 2 + (b.sub ? -2 : 5);
    text(ctx, b.label, b.x + b.w / 2, labelY, { size: 16, weight: 600, color: THEME.text, align: 'center' });
    if (b.sub) {
      text(ctx, b.sub, b.x + b.w / 2, b.y + b.h / 2 + 18, { size: 11, color: THEME.muted, align: 'center' });
    }
    return;
  }

  // 暗边（按下后露出来）
  fillRound(ctx, b.x, b.y + (THEME.shadow === 'hard' ? 4 : 3), b.w, b.h, b.r || 16, THEME.btnEdge);
  var g = ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
  g.addColorStop(0, pressed ? THEME.btnAPress : THEME.btnA);
  g.addColorStop(1, pressed ? THEME.btnBPress : THEME.btnB);
  fillRound(ctx, b.x, b.y + dy, b.w, b.h, b.r || 16, g);

  if (b.sub) {
    text(ctx, b.label, b.x + b.w / 2 - 30, b.y + dy + b.h / 2 + 6, { size: 18, weight: 700, color: THEME.btnInk, align: 'center' });
    text(ctx, b.sub, b.x + b.w / 2 + measure(ctx, b.label, 18, 700) / 2 - 26, b.y + dy + b.h / 2 + 5,
      { size: 11, color: THEME.btnInkSub, align: 'left' });
  } else {
    text(ctx, b.label, b.x + b.w / 2, b.y + dy + b.h / 2 + 6, { size: 17, weight: 700, color: THEME.btnInk, align: 'center' });
  }
}

function inRect(b, px, py) {
  return px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h;
}

/** 土块（未挖）：浮雕感 */
function dirtCell(ctx, x, y, s) {
  var g = ctx.createLinearGradient(0, y, 0, y + s);
  g.addColorStop(0, THEME.dirtTop);
  g.addColorStop(1, THEME.dirtBottom);
  fillRound(ctx, x, y, s, s, s * 0.16, g);
  // 顶高光
  ctx.save();
  roundRect(ctx, x + 1, y + 1, s - 2, s - 2, s * 0.16);
  ctx.strokeStyle = THEME.dirtHi;
  ctx.lineWidth = THEME.borderW || 1;
  ctx.stroke();
  ctx.restore();
}

/** 已挖开的坑 */
function openCell(ctx, x, y, s) {
  fillRound(ctx, x, y, s, s, s * 0.16, THEME.openFill);
  ctx.save();
  roundRect(ctx, x + 1, y + 1, s - 2, s - 2, s * 0.16);
  ctx.strokeStyle = THEME.openStroke;
  ctx.lineWidth = THEME.borderW || 1;
  ctx.stroke();
  ctx.restore();
}

/** 矿块：八边形切面 + 径向高光 */
function goldNugget(ctx, cx, cy, r, glow) {
  ctx.save();
  if (glow) {
    var rg = ctx.createRadialGradient(cx, cy, r * 0.3, cx, cy, r * 2.1);
    rg.addColorStop(0, 'rgba(255,200,90,0.30)');
    rg.addColorStop(1, 'rgba(255,200,90,0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(cx, cy, r * 2.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.beginPath();
  var pts = 8;
  for (var i = 0; i < pts; i++) {
    var a = -Math.PI / 2 + (i * 2 * Math.PI) / pts;
    var rad = r * (i % 2 === 0 ? 1 : 0.86);
    var px = cx + Math.cos(a) * rad;
    var py = cy + Math.sin(a) * rad;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  var lg = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  lg.addColorStop(0, THEME.goldA);
  lg.addColorStop(0.45, THEME.goldB);
  lg.addColorStop(1, THEME.goldC);
  ctx.fillStyle = lg;
  ctx.fill();
  ctx.strokeStyle = THEME.goldLine;
  ctx.lineWidth = 1;
  ctx.stroke();
  // 高光点
  ctx.beginPath();
  ctx.arc(cx - r * 0.25, cy - r * 0.3, r * 0.22, 0, Math.PI * 2);
  ctx.fillStyle = THEME.goldHi;
  ctx.fill();
  ctx.restore();
}

/** 标记（小旗） */
function flagMark(ctx, cx, cy, r) {
  ctx.save();
  ctx.strokeStyle = THEME.muted;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.15, cy + r * 0.55);
  ctx.lineTo(cx - r * 0.15, cy - r * 0.55);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.15, cy - r * 0.55);
  ctx.lineTo(cx + r * 0.55, cy - r * 0.28);
  ctx.lineTo(cx - r * 0.15, cy - r * 0.02);
  ctx.closePath();
  ctx.fillStyle = THEME.muted;
  ctx.fill();
  ctx.restore();
}

function pill(ctx, x, y, label, opt) {
  var o = opt || {};
  ctx.save();
  ctx.font = font(o.size || 12, 500);
  var w = ctx.measureText(label).width + 24;
  ctx.restore();
  fillRound(ctx, x, y, w, o.h || 26, (o.h || 26) / 2, o.fill || 'rgba(255,210,122,0.10)');
  strokeRound(ctx, x, y, w, o.h || 26, (o.h || 26) / 2, o.line || 'rgba(255,210,122,0.28)', 1);
  text(ctx, label, x + w / 2, y + (o.h || 26) / 2 + 4, { size: o.size || 12, color: o.color || THEME.gold, align: 'center' });
  return w;
}

module.exports = {
  THEME: THEME,
  setTheme: setTheme,
  getTheme: getTheme, W: W, H: H, FONT: FONT, font: font,
  roundRect: roundRect, fillRound: fillRound, strokeRound: strokeRound,
  text: text, measure: measure, wrap: wrap, button: button, inRect: inRect,
  dirtCell: dirtCell, openCell: openCell, goldNugget: goldNugget, flagMark: flagMark, pill: pill
};

};

M['ui/fx.js'] = function (module, exports, require) {
/**
 * 表现层特效（纯逻辑，不画东西——画交给 screens）。
 *
 * 设计原则：
 * 1. 所有时长按毫秒算，用 Date.now()，跟帧率解耦；
 * 2. 每个格子同一时刻只留一条特效用（后进的覆盖先进的），避免几十个动画同时跑；
 * 3. 屏幕级的「快门」和「面板弹入」是全局单例，切屏/过关各触发一次。
 */
var E = require('ui/ease.js');

var CELL_DUR = { empty: 320, gold: 420, num: 200, mark: 240 };
var SHUTTER_DUR = 220;
var PANEL_DUR = 360;

var speed = 1;      // 演示/截图时放慢（?slow=6）
var cells = {};
var tweens = [];
var shutterT0 = -1e9;
var panelT0 = -1e9;

function setSpeed(v) { speed = (v && v > 0) ? v : 1; }

function reset() {
  cells = {};
  tweens.length = 0;
  shutterT0 = -1e9;
  panelT0 = -1e9;
}

function put(cell, kind) {
  cells[cell] = { kind: kind, t0: Date.now(), dur: (CELL_DUR[kind] || 240) * speed };
}

/** 读一个格子当前的特效状态：{ kind, k } 或 null */
function cell(cell) {
  var a = cells[cell];
  if (!a) return null;
  var k = (Date.now() - a.t0) / a.dur;
  if (k >= 1) { delete cells[cell]; return null; }
  return { kind: a.kind, k: E.clamp01(k) };
}

function digEmpty(c) { put(c, 'empty'); }
function digGold(c) { put(c, 'gold'); }
function digNumber(c) { put(c, 'num'); }
function markCell(c) { put(c, 'mark'); }

/** 通用补间：onUpdate(t) 里 t 已过缓动 */
function tween(opt) {
  tweens.push({
    t0: Date.now() + (opt.delay || 0),
    dur: opt.dur || 200,
    ease: opt.ease || E.outCubic,
    onUpdate: opt.onUpdate,
    onDone: opt.onDone,
    fired: false,
    done: false
  });
}

/** 每帧调一次：推进补间、清理过期特效 */
function update() {
  var now = Date.now();
  for (var i = tweens.length - 1; i >= 0; i--) {
    var tw = tweens[i];
    if (now < tw.t0) continue;
    var k = E.clamp01((now - tw.t0) / tw.dur);
    if (tw.onUpdate) tw.onUpdate(k === 1 ? 1 : tw.ease(k));
    if (k >= 1) {
      if (!tw.fired && tw.onDone) { tw.fired = true; tw.onDone(); }
      tweens.splice(i, 1);
    }
  }
  // 清掉已经过期的格子特效，别让字典无限长
  for (var key in cells) {
    if (now - cells[key].t0 > cells[key].dur) delete cells[key];
  }
}

/** 切屏快门：0 → 1，画在屏幕最上层的一层薄幕 */
function shutter() { shutterT0 = Date.now(); }

function shutterK() {
  var k = (Date.now() - shutterT0) / (SHUTTER_DUR * speed);
  return k >= 1 ? 1 : E.outCubic(E.clamp01(k));
}

/** 结算面板弹入：返回 0→1 的进度（outBack 已含回弹） */
function panelIn() { panelT0 = Date.now(); }

function panelK() {
  var k = (Date.now() - panelT0) / (PANEL_DUR * speed);
  return k >= 1 ? 1 : E.clamp01(k);
}

/** 有动画在跑吗——渲染循环靠它决定要不要继续画帧 */
function busy() {
  if (tweens.length > 0) return true;
  for (var k in cells) { return true; }
  return shutterK() < 1 || panelK() < 1;
}

module.exports = {
  busy: busy,
  setSpeed: setSpeed,
  reset: reset,
  cell: cell,
  digEmpty: digEmpty,
  digGold: digGold,
  digNumber: digNumber,
  markCell: markCell,
  tween: tween,
  update: update,
  shutter: shutter,
  shutterK: shutterK,
  panelIn: panelIn,
  panelK: panelK
};

};

M['ui/screens.js'] = function (module, exports, require) {
/**
 * 四屏绘制：首页 / 对局 / 通关 / 失败（外加规则弹层）。
 * 每个函数返回可点区域数组：[{ id, x, y, w, h }]，由 app.js 做命中与动作分发。
 * 设计坐标 375×812。
 */
'use strict';

var D = require('ui/draw.js');
var E = require('ui/ease.js');
var FX = require('ui/fx.js');
var T = D.THEME;

function bg(ctx) {
  var g = ctx.createRadialGradient(187, 120, 40, 187, 420, 620);
  g.addColorStop(0, D.THEME.bgA);
  g.addColorStop(0.55, D.THEME.bgB);
  g.addColorStop(1, D.THEME.bgC);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, D.W, D.H);
}

function vignette(ctx) {
  var g = ctx.createLinearGradient(0, D.H - 220, 0, D.H);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, D.THEME.vignette);
  ctx.fillStyle = g;
  ctx.fillRect(0, D.H - 220, D.W, 220);
}

function topbar(ctx, st, hits, opt) {
  var o = opt || {};
  // 返回
  D.fillRound(ctx, 16, 40, 44, 44, 22, D.THEME.surface);
  D.strokeRound(ctx, 16, 40, 44, 44, 22, T.line, 1);
  ctx.save();
  ctx.strokeStyle = T.text2;
  ctx.lineWidth = 1.8;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(42, 55);
  ctx.lineTo(34, 62);
  ctx.lineTo(42, 69);
  ctx.stroke();
  ctx.restore();
  hits.push({ id: 'back', x: 16, y: 40, w: 44, h: 44 });

  D.text(ctx, o.title || '', 187.5, 62, { size: 20, weight: 700, color: T.text, align: 'center' });
  if (o.sub) D.text(ctx, o.sub, 187.5, 84, { size: 11, color: T.muted, align: 'center' });
}

function hudCard(ctx, x, y, w, h, label, value, accent) {
  D.fillRound(ctx, x, y, w, h, 14, T.surface);
  D.strokeRound(ctx, x, y, w, h, 14, T.lineSoft, 1);
  D.text(ctx, label, x + w / 2, y + 20, { size: 10.5, color: T.muted, align: 'center' });
  D.text(ctx, value, x + w / 2, y + 44, { size: 19, weight: 700, color: accent || T.text, align: 'center' });
}

/**
 * 棋盘。
 * geo: { x, y, size, gap }
 * 返回 { cells: [{x,y,s,index}], draws }
 */
function board(ctx, st, geo, opt) {
  var g = st.game;
  var n = g.n;
  var gap = geo.gap === undefined ? 7 : geo.gap;
  var s = (geo.size - gap * (n - 1)) / n;
  var cells = [];
  var revealAll = opt && opt.revealAll;
  var ringCell = opt && opt.ringCell;
  var highlight = opt && opt.highlight;

  for (var r = 0; r < n; r++) {
    for (var c = 0; c < n; c++) {
      var i = r * n + c;
      var x = geo.x + c * (s + gap);
      var y = geo.y + r * (s + gap);
      cells.push({ x: x, y: y, s: s, index: i });

      var found = g.found[i] === true;
      var open = g.open[i] === true;
      var goldHere = g.goldSet[i] === true;
      var f = FX ? FX.cell(i) : null;

      if (found) {
        D.openCell(ctx, x, y, s);
        var gs = 1;
        if (f && f.kind === 'gold') {
          gs = 0.55 + 0.45 * E.outBack(f.k);
          ctx.save();
          ctx.globalAlpha = (1 - f.k) * 0.55;
          var pad = 2 + f.k * 7;
          D.strokeRound(ctx, x - pad, y - pad, s + pad * 2, s + pad * 2, s * 0.3, T.gold, 2);
          ctx.restore();
        }
        D.goldNugget(ctx, x + s / 2, y + s / 2, s * 0.30 * gs, true);
      } else if (open) {
        D.openCell(ctx, x, y, s);
        var v = g.digits[i];
        var col = v === 0 ? T.faint : (v <= 2 ? T.text2 : T.gold);
        var alpha = 1;
        var dy = 0;
        if (f && f.kind === 'num') {
          alpha = f.k;
          dy = (1 - f.k) * -6;
        } else if (f && f.kind === 'empty') {
          alpha = Math.min(1, f.k * 2.2);
        }
        ctx.save();
        ctx.globalAlpha = alpha;
        D.text(ctx, String(v), x + s / 2, y + s / 2 + s * 0.13 + dy, {
          size: Math.round(s * 0.44), weight: 500, color: col, align: 'center'
        });
        ctx.restore();
        if (f && f.kind === 'empty') {
          ctx.save();
          ctx.globalAlpha = (1 - f.k) * 0.5;
          var rp = s * 0.5 + f.k * s * 0.62;
          D.strokeRound(ctx, x + s / 2 - rp, y + s / 2 - rp, rp * 2, rp * 2, rp * 0.9, T.gold, 2);
          ctx.restore();
        }
      } else if (revealAll && goldHere) {
        D.openCell(ctx, x, y, s);
        D.goldNugget(ctx, x + s / 2, y + s / 2, s * 0.28, false);
      } else if (revealAll) {
        D.openCell(ctx, x, y, s);
        D.text(ctx, String(g.digits[i]), x + s / 2, y + s / 2 + s * 0.13, {
          size: Math.round(s * 0.44), weight: 500, color: T.text2, align: 'center'
        });
      } else {
        D.dirtCell(ctx, x, y, s);
        if (g.flags[i]) {
          var fs = 1;
          if (f && f.kind === 'mark') fs = 0.6 + 0.4 * E.outBack(f.k);
          D.flagMark(ctx, x + s / 2, y + s / 2, s * 0.3 * fs);
        }
        if (highlight && highlight.indexOf(i) !== -1) {
          D.strokeRound(ctx, x, y, s, s, s * 0.16, 'rgba(255,210,122,0.55)', 1.5);
        }
      }

      if (ringCell === i) {
        D.strokeRound(ctx, x - 1.5, y - 1.5, s + 3, s + 3, s * 0.18, T.danger, 2);
      }
    }
  }
  return cells;
}

/* ============================ 首页 ============================ */

function home(ctx, st, hits) {
  var t = st.t;
  bg(ctx);

  D.text(ctx, t('title'), 24, 68, { size: 19, weight: 700, color: T.goldSoft });

  var pw = D.pill(ctx, 24, 104, t('subtitle'), { size: 11.5 });
  D.text(ctx, '', 24 + pw, 104);

  D.text(ctx, t('hero1'), 24, 178, { size: 34, weight: 700, color: T.text });
  var line2 = t('hero2');
  var acc = t('heroAccent') || '';
  var at = acc ? line2.indexOf(acc) : -1;
  if (at >= 0) {
    var head = line2.slice(0, at);
    var rest = line2.slice(at + acc.length);
    var x1 = 24 + D.measure(ctx, head, 34, 700);
    var x2 = x1 + D.measure(ctx, acc, 34, 700);
    D.text(ctx, head, 24, 220, { size: 34, weight: 700, color: T.text });
    D.text(ctx, acc, x1, 220, { size: 34, weight: 700, color: T.gold });
    D.text(ctx, rest, x2, 220, { size: 34, weight: 700, color: T.text });
  } else {
    D.text(ctx, line2, 24, 220, { size: 34, weight: 700, color: T.text });
  }

  var descLines = D.wrap(ctx, t('heroDesc'), 300, 12.5, 400);
  for (var i = 0; i < descLines.length; i++) {
    D.text(ctx, descLines[i], 24, 256 + i * 21, { size: 12.5, color: T.muted });
  }

  // 装饰盘（用一关的真实数据，静止）
  var size = 268;
  var geo = { x: (D.W - size) / 2, y: 306, size: size, gap: 8 };
  D.fillRound(ctx, geo.x - 12, geo.y - 12, size + 24, size + 24, 20, 'rgba(255,225,180,0.035)');
  board(ctx, st, geo, {});

  // 连签一行
  var y = 610;
  var streak = st.save.stats.streak || 0;
  for (var d = 0; d < 7; d++) {
    ctx.beginPath();
    ctx.arc(30 + d * 15, y - 4, d < streak ? 4.2 : 3.4, 0, Math.PI * 2);
    ctx.fillStyle = d < streak ? T.gold : 'rgba(255,225,180,0.16)';
    ctx.fill();
  }
  D.text(ctx, t('streak', { days: streak, best: st.save.stats.bestLevel || 1 }), 134, y, { size: 12.5, color: T.text2 });
  D.text(ctx, t('daily'), 351, y, { size: 12, color: T.muted, align: 'right' });
  hits.push({ id: 'daily', x: 270, y: y - 20, w: 81, h: 44 });

  var lv = st.level;
  var startId = st.startLevelId || 1;
  var startLv = null;
  if (st.levelsById && st.levelsById[startId]) startLv = st.levelsById[startId];
  var sub = '';
  if (startLv) sub = t('startMeta', { n: startLv.id, s: startLv.n, b: startLv.budget });
  D.button(ctx, { x: 20, y: 654, w: 335, h: 58, r: 16, label: startId > 1 ? t('continueLevel', { n: startId }) : t('start'), sub: sub, kind: 'gold' }, st.pressed === 'start');
  hits.push({ id: 'start', x: 20, y: 654, w: 335, h: 58 });

  vignette(ctx);
  tabbar(ctx, st, hits, 'dig');
}

function tabbar(ctx, st, hits, active) {
  var y = D.H - 74;
  ctx.fillStyle = 'rgba(8,6,4,0.92)';
  ctx.fillRect(0, y, D.W, 74);
  ctx.fillStyle = T.lineSoft;
  ctx.fillRect(0, y, D.W, 1);
  var items = [
    { id: 'tab-dig', label: st.t('tabDig'), key: 'dig' },
    { id: 'tab-book', label: st.t('tabBook'), key: 'book' },
    { id: 'tab-log', label: st.t('tabLog'), key: 'log' }
  ];
  for (var i = 0; i < items.length; i++) {
    var cx = D.W * (i + 0.5) / 3;
    var on = active === items[i].key;
    ctx.save();
    ctx.strokeStyle = on ? T.gold : T.faint;
    ctx.fillStyle = on ? T.gold : T.faint;
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (items[i].key === 'dig') {
      // 铲子：一横 + 一竖 + 铲头
      ctx.beginPath();
      ctx.moveTo(cx - 7, y + 30);
      ctx.lineTo(cx + 3, y + 17);
      ctx.moveTo(cx + 1, y + 15);
      ctx.lineTo(cx + 9, y + 23);
      ctx.lineTo(cx + 3, y + 29);
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - 10, y + 33);
      ctx.lineTo(cx - 4, y + 27);
      ctx.stroke();
    } else if (items[i].key === 'book') {
      // 图鉴：两页书
      ctx.beginPath();
      ctx.moveTo(cx, y + 19);
      ctx.lineTo(cx, y + 32);
      ctx.moveTo(cx, y + 19);
      ctx.lineTo(cx - 10, y + 22);
      ctx.lineTo(cx - 10, y + 32);
      ctx.lineTo(cx, y + 32);
      ctx.moveTo(cx, y + 19);
      ctx.lineTo(cx + 10, y + 22);
      ctx.lineTo(cx + 10, y + 32);
      ctx.lineTo(cx, y + 32);
      ctx.stroke();
    } else {
      // 记录：三条横线
      for (var li = 0; li < 3; li++) {
        ctx.beginPath();
        ctx.moveTo(cx - 9, y + 19 + li * 6);
        ctx.lineTo(cx + 9 - (li === 2 ? 5 : 0), y + 19 + li * 6);
        ctx.stroke();
      }
    }
    ctx.restore();
    D.text(ctx, items[i].label, cx, y + 54, { size: 11, color: on ? T.gold : T.faint, align: 'center' });
    hits.push({ id: items[i].id, x: cx - 40, y: y + 4, w: 80, h: 66 });
  }
}

/* ============================ 对局 ============================ */

function play(ctx, st, hits) {
  var t = st.t;
  var g = st.game;
  bg(ctx);
  topbar(ctx, st, hits, {
    title: st.t('levelTitle', { n: g.levelId }),
    sub: st.t('levelMeta', { s: g.n, g: g.goldTotal })
  });

  // HUD
  var w = (335 - 16) / 3;
  hudCard(ctx, 20, 104, w, 60, t('hudLeft'), g.digsLeft + ' / ' + g.limit, g.digsLeft <= 1 ? T.danger : T.text);
  hudCard(ctx, 20 + w + 8, 104, w, 60, t('hudFound'), Object.keys(g.found).length + ' / ' + g.goldTotal, T.gold);
  hudCard(ctx, 20 + (w + 8) * 2, 104, w, 60, t('hudTime'), st.timeText || '00:00', T.text2);

  // 棋盘
  var size = 311;
  var geo = { x: 20 + (335 - size) / 2, y: 184, size: size, gap: 7 };
  D.fillRound(ctx, geo.x - 12, geo.y - 12, size + 24, size + 24, 20, D.THEME.surfaceFaint);
  var cells = board(ctx, st, geo, { highlight: st.lastReveal });
  for (var i = 0; i < cells.length; i++) {
    hits.push({ id: 'cell:' + cells[i].index, x: cells[i].x, y: cells[i].y, w: cells[i].s, h: cells[i].s });
  }

  // 规则提示
  var by = geo.y + size + 34;
  var line = t('ruleLine');
  D.text(ctx, line, 187.5, by, { size: 12, color: T.muted, align: 'center' });
  D.text(ctx, typeof line === 'string' ? '' : '', 0, 0);

  // 工具栏：撤销 / 标记 / 提示 / 规则（撤销放最左，误点第一反应就是它）
  var ty = 668;
  var tw = (335 - 24) / 4;
  toolBtn(ctx, 20, ty, tw, 64, t('tipUndo'), st.canUndo ? t('tipUndoFree') : t('tipUndoEmpty'), 'undo', st.pressed, hits, !st.canUndo);
  toolBtn(ctx, 20 + tw + 8, ty, tw, 64, t('tipFlag'), t('tipFlagFree'), 'flag', st.pressed, hits);
  toolBtn(ctx, 20 + (tw + 8) * 2, ty, tw, 64, t('tipHint'), st.save.hintUsed[g.levelId] ? t('tipAdBadge') : t('tipHintFree'), 'hint', st.pressed, hits);
  toolBtn(ctx, 20 + (tw + 8) * 3, ty, tw, 64, t('tipRule'), '', 'rule', st.pressed, hits);

  // 底部状态
  D.text(ctx, st.toast || '', 187.5, 762, { size: 11, color: st.toastColor || T.faint, align: 'center' });

  vignette(ctx);
}

function toolBtn(ctx, x, y, w, h, label, sub, id, pressed, hits, dim) {
  ctx.save();
  if (dim) ctx.globalAlpha = 0.45;
  D.fillRound(ctx, x, y, w, h, 14, T.surface);
  D.strokeRound(ctx, x, y, w, h, 14, T.lineSoft, 1);
  // 图标：简单符号
  ctx.save();
  ctx.strokeStyle = T.text2;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'round';
  var cx = x + w / 2, cy = y + 22;
  if (id === 'undo') {
    ctx.beginPath();
    ctx.moveTo(cx + 7, cy + 3);
    ctx.arc(cx, cy + 3, 7, 0, Math.PI, true);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 7, cy - 1);
    ctx.lineTo(cx - 7, cy + 4);
    ctx.stroke();
  } else if (id === 'hint') {
    ctx.beginPath();
    ctx.arc(cx, cy - 1, 6, Math.PI * 0.15, Math.PI * 0.85 + Math.PI);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 3, cy + 6);
    ctx.lineTo(cx + 3, cy + 6);
    ctx.stroke();
  } else if (id === 'flag') {
    ctx.beginPath();
    ctx.moveTo(cx - 3, cy + 8);
    ctx.lineTo(cx - 3, cy - 8);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 3, cy - 8);
    ctx.lineTo(cx + 6, cy - 4);
    ctx.lineTo(cx - 3, cy);
    ctx.stroke();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy - 3);
    ctx.lineTo(cx, cy + 1);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy + 5, 0.9, 0, Math.PI * 2);
    ctx.fillStyle = T.text2;
    ctx.fill();
  }
  ctx.restore();
  D.text(ctx, label, x + w / 2, y + 46, { size: 13, weight: 500, color: T.text, align: 'center' });
  if (sub) D.text(ctx, sub, x + w / 2, y + 60, { size: 9.5, color: T.muted, align: 'center' });
  hits.push({ id: 'tool-' + id, x: x, y: y, w: w, h: h });
  ctx.restore();
}

/* ============================ 通关 ============================ */

function win(ctx, st, hits) {
  var t = st.t;
  var g = st.game;
  bg(ctx);
  topbar(ctx, st, hits, { title: st.t('levelTitle', { n: g.levelId }), sub: st.t('levelMeta', { s: g.n, g: g.goldTotal }) });

  // 结算卡（弹入 + 矿块错峰）
  var pk = FX.panelK();
  ctx.save();
  ctx.globalAlpha = 0.25 + 0.75 * Math.min(1, pk * 1.6);
  ctx.translate(0, (1 - pk) * -14);
  D.fillRound(ctx, 20, 104, 335, 176, 20, D.THEME.surface);
  D.strokeRound(ctx, 20, 104, 335, 176, 20, T.line, 1);
  var cx = 187.5;
  var golds = g.goldTotal;
  var span = Math.min(3, golds);
  for (var i = 0; i < span; i++) {
    var kk = E.outBack(E.clamp01((pk - i * 0.14) / 0.72));
    D.goldNugget(ctx, cx + (i - (span - 1) / 2) * 46, 158, (17 + (i === 1 ? 3 : 0)) * (0.4 + 0.6 * kk), true);
  }
  D.text(ctx, t('winTitle', { k: golds }), cx, 214, { size: 28, weight: 700, color: T.gold, align: 'center' });
  D.text(ctx, t('winDesc'), cx, 244, { size: 12.5, color: T.muted, align: 'center' });
  ctx.restore();

  // 三格数据
  var w = (335 - 16) / 3;
  hudBig(ctx, 20, 296, w, 74, String(g.digsLeft), t('winShovel'));
  hudBig(ctx, 20 + w + 8, 296, w, 74, st.timeText || '00:00', t('winTime'));
  hudBig(ctx, 20 + (w + 8) * 2, 296, w, 74, String(st.boxesOpened || 1), t('winBox'));

  // 宝箱入账
  var reward = st.lastReward || 'shovel';
  D.fillRound(ctx, 20, 386, 335, 78, 16, T.surface);
  D.strokeRound(ctx, 20, 386, 335, 78, 16, T.lineSoft, 1);
  D.fillRound(ctx, 34, 400, 44, 44, 12, reward === 'bomb' ? 'rgba(78,169,164,0.22)' : 'rgba(255,210,122,0.18)');
  D.goldNugget(ctx, 56, 422, 9, false);
  D.text(ctx, (reward === 'bomb' ? t('boxBomb') : t('boxShovel')) + ' ×1', 90, 416, { size: 14, weight: 600, color: T.text });
  var inv = st.save.inventory[reward] || 0;
  D.text(ctx, t('boxGot') + '（' + inv + '/3）', 90, 438, { size: 10.5, color: T.muted });
  if (inv >= 3) {
    D.text(ctx, t('inventoryFull'), 338, 424, { size: 11, color: T.danger, align: 'right' });
  } else {
    D.fillRound(ctx, 262, 404, 78, 30, 15, D.THEME.surface3);
    D.strokeRound(ctx, 262, 404, 78, 30, 15, T.line, 1);
    D.text(ctx, t('adDouble'), 301, 424, { size: 11, color: T.gold, align: 'center' });
    hits.push({ id: 'ad-double', x: 262, y: 404, w: 78, h: 30 });
  }

  D.button(ctx, { x: 20, y: 654, w: 335, h: 58, r: 16, label: t('next'), sub: st.nextSub || '' }, st.pressed === 'next');
  hits.push({ id: 'next', x: 20, y: 654, w: 335, h: 58 });
  D.fillRound(ctx, 20, 724, 335, 46, 14, D.THEME.surfaceFaint);
  D.strokeRound(ctx, 20, 724, 335, 46, 14, T.lineSoft, 1);
  D.text(ctx, t('home'), 187.5, 753, { size: 14, color: T.text2, align: 'center' });
  hits.push({ id: 'home', x: 20, y: 724, w: 335, h: 46 });
  vignette(ctx);
}

function hudBig(ctx, x, y, w, h, value, label) {
  D.fillRound(ctx, x, y, w, h, 14, T.surface);
  D.strokeRound(ctx, x, y, w, h, 14, T.lineSoft, 1);
  D.text(ctx, value, x + w / 2, y + 34, { size: 19, weight: 700, color: T.text, align: 'center' });
  D.text(ctx, label, x + w / 2, y + 56, { size: 10.5, color: T.muted, align: 'center' });
}

/* ============================ 失败 ============================ */

function lose(ctx, st, hits) {
  var t = st.t;
  var g = st.game;
  bg(ctx);
  topbar(ctx, st, hits, { title: st.t('levelTitle', { n: g.levelId }), sub: st.t('levelMeta', { s: g.n, g: g.goldTotal }) });

  var left = g.goldTotal - Object.keys(g.found).length;
  D.text(ctx, t('loseTitle', { n: left }), 187.5, 130, { size: 24, weight: 700, color: T.text, align: 'center' });
  D.text(ctx, t('loseDesc'), 187.5, 158, { size: 12, color: T.gold, align: 'center' });

  var size = 300;
  var geo = { x: 20 + (335 - size) / 2, y: 180, size: size, gap: 7 };
  D.fillRound(ctx, geo.x - 12, geo.y - 12, size + 24, size + 24, 20, D.THEME.surfaceFaint);
  board(ctx, st, geo, { ringCell: st.gambleCell });

  // 三行账
  var y = 516;
  D.fillRound(ctx, 20, y, 335, 92, 16, T.surface);
  D.strokeRound(ctx, 20, y, 335, 92, 16, T.lineSoft, 1);
  var rows = [
    [t('loseSolution'), t('loseShovels', { a: st.solutionShovels || g.limit, b: st.solutionProbes || 3 }), T.text2],
    [t('loseUsed'), t('loseUsedVal', { a: g.digsUsed, b: st.wasted || 0 }), T.danger],
    [t('loseGamble'), t('loseGambleVal', { n: st.gambleCount || 3 }), T.text2]
  ];
  for (var i = 0; i < rows.length; i++) {
    D.text(ctx, rows[i][0], 38, y + 26 + i * 26, { size: 12.5, color: T.muted });
    D.text(ctx, rows[i][1], 337, y + 26 + i * 26, { size: 12.5, weight: 500, color: rows[i][2], align: 'right' });
  }

  D.button(ctx, {
    x: 20, y: 628, w: 335, h: 58, r: 16,
    label: t('revive'), sub: t('reviveSub')
  }, st.pressed === 'revive');
  hits.push({ id: 'revive', x: 20, y: 628, w: 335, h: 58 });

  D.fillRound(ctx, 20, 698, 335, 46, 14, D.THEME.surfaceFaint);
  D.strokeRound(ctx, 20, 698, 335, 46, 14, T.lineSoft, 1);
  D.text(ctx, t('restart'), 187.5, 727, { size: 13, color: T.text2, align: 'center' });
  hits.push({ id: 'restart', x: 20, y: 698, w: 335, h: 46 });

  D.text(ctx, t('restartNote'), 187.5, 770, { size: 10, color: T.text2, align: 'center', maxWidth: 335 });
  vignette(ctx);
}

/* ============================ 规则弹层 ============================ */

function rules(ctx, st, hits) {
  ctx.fillStyle = 'rgba(0,0,0,0.62)';
  ctx.fillRect(0, 0, D.W, D.H);
  var x = 20, y = 200, w = 335, h = 372;
  D.fillRound(ctx, x, y, w, h, 22, D.THEME.panel);
  D.strokeRound(ctx, x, y, w, h, 22, T.line, 1);
  D.text(ctx, st.t('ruleTitle'), x + 24, y + 44, { size: 18, weight: 700, color: T.gold });
  var keys = ['rule1', 'rule2', 'rule3', 'rule4', 'rule5', 'rule6'];
  for (var i = 0; i < keys.length; i++) {
    var lines = D.wrap(ctx, st.t(keys[i]), w - 64, 12.5, 400);
    for (var k = 0; k < lines.length; k++) {
      D.text(ctx, lines[k], x + (k === 0 ? 40 : 40), y + 82 + i * 40 + k * 18, { size: 12.5, color: T.text2 });
    }
    ctx.beginPath();
    ctx.arc(x + 28, y + 76 + i * 40, 3, 0, Math.PI * 2);
    ctx.fillStyle = T.gold;
    ctx.fill();
  }
  D.fillRound(ctx, x + 24, y + h - 68, w - 48, 44, 14, D.THEME.accentSoft);
  D.text(ctx, st.t('close'), x + w / 2, y + h - 40, { size: 14, weight: 600, color: T.gold, align: 'center' });
  hits.push({ id: 'rule-close', x: x + 24, y: y + h - 68, w: w - 48, h: 44 });
}

module.exports = {
  bg: bg,
  home: home,
  play: play,
  win: win,
  lose: lose,
  rules: rules,
  board: board
};

};

M['app.js'] = function (module, exports, require) {
/**
 * 应用层：状态机 + 输入 + 存档/广告接线。
 * 与平台无关：platform 由 web/main.js 或 minigame/game.js 注入。
 *
 * platform = {
 *   storage: { get(key), set(key, value) },
 *   ads: AdManager,
 *   levels: [level, ...],
 *   lang: 'zh' | 'en',
 *   onExit: function(){}        // 小程序返回键
 * }
 */
'use strict';

var RULES = require('core/rules.js');
var SAVE = require('core/save.js');
var I18N = require('core/i18n.js');
var D = require('ui/draw.js');
var SCREENS = require('ui/screens.js');
var FX = require('ui/fx.js');

function createApp(canvas, platform) {
  var ctx = canvas.getContext('2d');
  var lang = platform.lang || 'zh';
  var t = function (key, vars) { return I18N.t(lang, key, vars); };

  var store = SAVE.createStore(platform.storage);
  var save = store.load();
  var ads = platform.ads;

  var st = {
    screen: 'home',
    game: null,
    level: null,
    save: save,
    t: t,
    lang: lang,
    theme: platform.theme || 'brutal',
    consent: platform.consent ? !!(save.settings && save.settings.consent) : true,
    pressed: null,
    toast: '',
    toastColor: null,
    toastAt: 0,
    flagMode: false,
    timeText: '00:00',
    startedAt: 0,
    boxesOpened: 0,
    lastReward: 'shovel',
    nextSub: '',
    solutionShovels: 0,
    solutionProbes: 0,
    wasted: 0,
    gambleCell: -1,
    gambleCount: 0,
    lastReveal: [],
    showRules: false,
    history: [],
    canUndo: false,
    trauma: 0,
    shakeT: 0,
    shakeLevel: 1,
    lastFrame: 0
  };

  // 关卡索引，首页/关卡切换用
  st.levelsById = {};
  for (var li = 0; li < platform.levels.length; li++) {
    st.levelsById[platform.levels[li].id] = platform.levels[li];
  }

  var hits = [];
  var scale = 1;
  var offsetX = 0;
  var offsetY = 0;
  var dpr = 1;

  /* ---------------- 尺寸 ---------------- */
  function resize() {
    var vp = platform.viewport ? platform.viewport() : {
      w: canvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 375),
      h: canvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 812),
      dpr: (typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1
    };
    var w = vp.w;
    var h = vp.h;
    dpr = vp.dpr || 1;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    scale = Math.min(w / D.W, h / D.H);
    offsetX = (w - D.W * scale) / 2;
    offsetY = (h - D.H * scale) / 2;
    dirtyFlag = true;   // 改尺寸会清空画布，必须立刻重画一帧
  }

  function toDesign(clientX, clientY) {
    var rect = canvas.getBoundingClientRect();
    var x = (clientX - rect.left - offsetX) / scale;
    var y = (clientY - rect.top - offsetY) / scale;
    return { x: x, y: y };
  }

  /* ---------------- 关卡 ---------------- */
  function levelById(id) {
    for (var i = 0; i < platform.levels.length; i++) {
      if (platform.levels[i].id === id) return platform.levels[i];
    }
    return platform.levels[0];
  }

  function beginLevel(id) {
    var lv = levelById(id);
    st.level = lv;
    st.game = RULES.createGame(lv);
    st.screen = 'play';
    if (FX) FX.reset();
    st.startedAt = Date.now();
    st.timeText = '00:00';
    st.flagMode = false;
    st.lastReveal = [];
    st.gambleCell = -1;
    st.showRules = false;
    st.history = [];
    st.canUndo = false;
    st.trauma = 0;
    // 面包屑：把矿块坐标藏起来，客户端只留规则需要的字段
    st.game.goldSet = {};
    for (var i = 0; i < lv.gold.length; i++) st.game.goldSet[lv.gold[i]] = true;
    dirty();
  }

  function fmtTime(ms) {
    var s = Math.floor(ms / 1000);
    var m = Math.floor(s / 60);
    s = s % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }

  /* ---------------- 提示与反馈 ---------------- */
  function toast(msg, color) {
    st.toast = msg;
    st.toastColor = color || D.THEME.muted;
    st.toastAt = Date.now() + 1800;
  }

  /* ---------------- 动作 ---------------- */
  function act(id) {
    if (id === 'start') {
      beginLevel(save.progress.currentLevel || 1);
      return;
    }
    if (id === 'back' || id === 'home') {
      st.screen = 'home';
      st.showRules = false;
      prepareHome();
      dirty();
      return;
    }
    if (id === 'next') {
      var nxt = (st.level ? st.level.id : 0) + 1;
      if (nxt > platform.levels.length) nxt = platform.levels.length;
      beginLevel(nxt);
      return;
    }
    if (id === 'restart') {
      beginLevel(st.level.id);
      toast(t('restartNote'), D.THEME.faint);
      return;
    }
    if (id === 'daily') {
      var day = new Date().toISOString().slice(0, 10);
      var seed = 0;
      for (var i = 0; i < day.length; i++) seed = (seed * 31 + day.charCodeAt(i)) % 1000;
      beginLevel(1 + (seed % platform.levels.length));
      toast(st.t('toastDaily', { d: day }), D.THEME.gold);
      return;
    }
    if (id === 'tool-undo') { undoLast(); return; }
    if (id === 'tool-rule') { st.showRules = true; dirty(); return; }
    if (id === 'rule-close') { st.showRules = false; dirty(); return; }
    if (id === 'tool-flag') {
      st.flagMode = !st.flagMode;
      toast(st.t(st.flagMode ? 'toastFlagOn' : 'toastFlagOff'), D.THEME.gold);
      dirty();
      return;
    }
    if (id === 'tool-hint') { doHint(); return; }
    if (id === 'revive') { doRevive(); return; }
    if (id === 'ad-double') { doDouble(); return; }
    if (id.indexOf('cell:') === 0) {
      doCell(Number(id.slice(5)));
      return;
    }
    if (id === 'consent-ok') {
      save.settings.consent = true;
      store.save(save);
      st.consent = true;
      st.pressed = null;
      dirty();
      return;
    }
    if (id.indexOf('tab-') === 0) {
      toast(st.t('toastTodo'), D.THEME.faint);
      dirty();
      return;
    }
  }

  function doHint() {
    var g = st.game;
    var used = !!(save.hintUsed && save.hintUsed[st.level.id]);
    if (!used) {
      // 每关第一次免费
      save.hintUsed = save.hintUsed || {};
      save.hintUsed[st.level.id] = true;
      store.save(save);
      hintApply();
      return;
    }
    ads.showRewarded(ads.PLACEMENTS.HINT).then(function (res) {
      if (!res.rewarded) {
        toast(st.t(res.reason === 'daily-cap' ? 'toastAdDailyCap' : 'toastAdSkipped'), D.THEME.danger);
        dirty();
        return;
      }
      hintApply();
    });
  }

  function hintApply() {
    var g = st.game;
    if (RULES.isOpen(g, g.hintCell)) return;
    // 用关卡下发的见证路径做提示：下一个该挖的格子
    var path = st.level.path || [];
    var next = -1;
    for (var i = 0; i < path.length; i++) {
      var cell = path[i][1];
      if (!RULES.isOpen(g, cell) && !RULES.isFound(g, cell)) { next = cell; break; }
    }
    if (next < 0) { toast(st.t('toastPathEnd'), D.THEME.faint); return; }
    st.lastReveal = [next];
    toast(st.t('toastHintAt', { n: path.length }), D.THEME.gold);
    dirty();
  }

  function doRevive() {
    ads.showRewarded(ads.PLACEMENTS.FAIL_CONTINUE).then(function (res) {
      if (!res.rewarded) { toast(st.t('toastAdRetry'), D.THEME.danger); dirty(); return; }
      st.game.status = 'playing';
      st.game.digsLeft += 2;
      st.game.limit += 2;
      st.screen = 'play';
      toast(st.t('toastRevived'), D.THEME.gold);
      dirty();
    });
  }

  function doDouble() {
    ads.showRewarded(ads.PLACEMENTS.WIN_DOUBLE).then(function (res) {
      if (!res.rewarded) { toast(st.t('toastAdSkipped'), D.THEME.danger); dirty(); return; }
      SAVE.addItem(save, st.lastReward, 1);
      store.save(save);
      toast(st.t('toastBoxDouble'), D.THEME.gold);
      dirty();
    });
  }

  /** 误点可回退：撤销上一铲（含扩散与连锁展开），不算重开、不返还道具 */
  function undoLast() {
    var g = st.game;
    if (!st.history || !st.history.length) { toast(st.t('toastUndoEmpty'), D.THEME.faint); dirty(); return; }
    if (g.status === 'won') { toast(st.t('toastUndoEmpty'), D.THEME.faint); dirty(); return; }
    var snap = st.history.pop();
    RULES.restoreFrom(g, snap);
    st.canUndo = st.history.length > 0;
    st.lastReveal = [];
    dirty();
  }

  function addTrauma(amount) {
    if (!st.shakeLevel) return;
    st.trauma = Math.min(1, st.trauma + amount * st.shakeLevel);
  }

  function doCell(i) {
    var g = st.game;
    if (st.flagMode) {
      var f = RULES.toggleFlag(g, i);
      if (!f.ok) toast(st.t('toastAlreadyOpen'), D.THEME.faint);
      else if (g.flags[i]) FX.markCell(i);
      dirty();
      return;
    }
    if (RULES.isOpen(g, i) || RULES.isFound(g, i)) return;
    if (g.digsLeft <= 0) { toast(t('noShovel'), D.THEME.danger); dirty(); return; }

    var wasZero = g.digits[i] === 0;
    st.history.push(RULES.snapshot(g));
    if (st.history.length > 120) st.history.shift();
    var ev = RULES.dig(g, i);
    if (!ev.ok) { st.history.pop(); return; }
    st.canUndo = true;
    st.lastReveal = wasZero ? [i] : [];
    if (ev.kind === 'gold') { addTrauma(0.18); FX.digGold(i); }
    else if (ev.kind === 'zero') { addTrauma(0.07); FX.digEmpty(i); }
    else FX.digNumber(i);

    if (ev.won) { addTrauma(0.12); onWin(); return; }
    if (ev.lost) { addTrauma(0.3); onLose(); return; }
    dirty();
  }

  function onWin() {
    st.timeText = fmtTime(Date.now() - st.startedAt);
    SAVE.recordWin(save, st.level.id, new Date().toISOString().slice(0, 10));
    var reward = st.level.id % 4 === 0 ? 'bomb' : 'shovel';
    var box = SAVE.openBox(save, st.level.id, reward);
    st.lastReward = reward;
    st.boxesOpened = box.granted ? 1 : 0;
    store.save(save);
    ads.onLevelEnd('win');
    st.nextSub = st.t('nextSub', { n: st.level.id + 1 });
    st.screen = 'win';
    maybeInterstitial();
    dirty();
  }

  function onLose() {
    st.timeText = fmtTime(Date.now() - st.startedAt);
    SAVE.recordLose(save);
    store.save(save);
    ads.onLevelEnd('lose');
    // 复盘：解法几铲、空了几次、还能赌哪
    var path = st.level.path || [];
    st.solutionShovels = st.level.budget;
    st.solutionProbes = 0;
    for (var i = 0; i < path.length; i++) if (path[i][0] === 'probe') st.solutionProbes++;
    st.wasted = st.game.digsUsed - st.solutionShovels;
    if (st.wasted < 0) st.wasted = 0;
    // 还能赌的地方：未挖开、非矿的格子里，离数字最近的几个
    var cand = [];
    for (var c = 0; c < st.game.n * st.game.n; c++) {
      if (!RULES.isOpen(st.game, c) && !RULES.isFound(st.game, c) && !RULES.isGold(st.game, c)) cand.push(c);
    }
    st.gambleCell = cand.length ? cand[cand.length - 1] : -1;
    st.gambleCount = Math.max(1, Math.min(3, cand.length));
    st.screen = 'lose';
    dirty();
  }

  function maybeInterstitial() {
    if (ads.canShowInterstitial().ok) {
      ads.showInterstitial(ads.PLACEMENTS.INTERSTITIAL);
    }
  }

  function prepareHome() {
    // 首页装饰盘：拿第 5 关，先挖两步，看起来像"正在挖"
    var lv = levelById(Math.min(5, platform.levels.length));
    var g = RULES.createGame(lv);
    var path = lv.path || [];
    for (var i = 0; i < Math.min(2, path.length); i++) RULES.dig(g, path[i][1]);
    st.game = g;
    st.level = lv;
    st.startLevelId = save.progress.currentLevel || 1;
  }

  /* ---------------- 渲染 ---------------- */
  var dirtyFlag = true;
  function dirty() { dirtyFlag = true; }

  /** 有空格就按词折行（英文不切在单词中间），没有空格按字符折 */
  function wrapWords(str, maxW) {
    if (str.indexOf(' ') < 0) return D.wrap(ctx, str, maxW, 13, 400);
    var words = str.split(' ');
    var out = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var test = cur ? cur + ' ' + words[i] : words[i];
      if (D.measure(ctx, test, 13, 400) > maxW && cur) { out.push(cur); cur = words[i]; }
      else cur = test;
    }
    if (cur) out.push(cur);
    return out;
  }

  /* ---------------- 隐私同意（首次启动只出一次） ---------------- */
  function drawConsent() {
    var t = st.t;
    ctx.save();
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = 'rgba(20,16,12,0.58)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.restore();
    var cw = D.W - 56, cxx = 28, chh = 356, cyy = (D.H - chh) / 2;
    D.fillRound(ctx, cxx, cyy, cw, chh, 20, D.THEME.surface);
    D.strokeRound(ctx, cxx, cyy, cw, chh, 20, D.THEME.line, D.THEME.borderW);
    D.text(ctx, t('consentTitle'), cxx + 22, cyy + 46, { size: 20, weight: 800, color: D.THEME.text });
    D.pill(ctx, cxx + 22, cyy + 60, t('consentTag'), { size: 11, h: 22, color: D.THEME.accent });
    // 中英长度差很多：按卡片宽度自动折行，别让英文溢出卡片
    var raw = String(t('consentBody')).split('\n');
    var lines = [];
    for (var i = 0; i < raw.length; i++) {
      var seg = wrapWords(raw[i], cw - 44);
      for (var j = 0; j < seg.length; j++) lines.push(seg[j]);
    }
    for (var k = 0; k < lines.length; k++) {
      D.text(ctx, lines[k], cxx + 22, cyy + 112 + k * 24, { size: 13, color: D.THEME.text2 });
    }
    D.text(ctx, t('consentPolicy'), cxx + 22, cyy + chh - 92, { size: 11.5, color: D.THEME.faint });
    var ok = {
      id: 'consent-ok', kind: 'primary',
      x: cxx + 22, y: cyy + chh - 74, w: cw - 44, h: 54, r: 16,
      label: t('consentOk'), pressed: st.pressed === 'consent-ok'
    };
    hits.push(ok);
    D.button(ctx, ok, ok.pressed);
    ctx.restore();
  }

  function render() {
    if (st.themeApplied !== st.theme && D.setTheme) {
      D.setTheme(st.theme);
      st.themeApplied = st.theme;
    }
    if (st.toast && Date.now() > st.toastAt) st.toast = '';
    ctx.save();
    // 先铺满整个画布（16:9 屏会留边，用主题底色补上，不出黑边）
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = D.THEME ? D.THEME.bgB : '#14100c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = D.THEME ? D.THEME.bgB : '#14100c';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 创伤震动：shake = trauma²（轻挖几乎不动，挖到矿才顿一下），用真实时间衰减
    var now = Date.now();
    var realDt = st.lastFrame ? Math.min(0.1, (now - st.lastFrame) / 1000) : 0;
    st.lastFrame = now;
    var dx = 0, dy = 0;
    if (st.trauma > 0) {
      st.trauma = Math.max(0, st.trauma - 1.2 * realDt);
      st.shakeT = (st.shakeT || 0) + realDt * 30;
      var amp = st.trauma * st.trauma;
      dx = 7 * amp * Math.sin(st.shakeT * 1.7);
      dy = 5 * amp * Math.sin(st.shakeT * 2.3);
      if (st.trauma === 0) { dx = 0; dy = 0; }
    }
    ctx.translate(offsetX + dx, offsetY + dy);
    ctx.scale(scale, scale);

    hits = [];
    if (FX) {
      FX.update();
      if (st.screen !== st.lastScreen) {
        st.lastScreen = st.screen;
        FX.shutter();
        if (st.screen === 'win' || st.screen === 'lose') FX.panelIn();
      }
    }
    if (st.screen === 'home') SCREENS.home(ctx, st, hits);
    else if (st.screen === 'play') {
      if (st.game.status === 'playing') st.timeText = fmtTime(Date.now() - st.startedAt);
      SCREENS.play(ctx, st, hits);
    } else if (st.screen === 'win') SCREENS.win(ctx, st, hits);
    else if (st.screen === 'lose') SCREENS.lose(ctx, st, hits);
    if (st.showRules) SCREENS.rules(ctx, st, hits);

    // 首次启动：隐私同意（合规要求，也必须挡住下层点击）
    if (!st.consent) {
      hits.length = 0;
      drawConsent();
    }

    // 切屏快门：一层薄幕快速淡出
    if (FX) {
      var sk = FX.shutterK();
      if (sk < 1) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);   // 设备像素空间，铺满整个画布
        ctx.globalAlpha = (1 - sk) * 0.6;
        ctx.fillStyle = D.THEME.bgA;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.restore();
      }
    }

    ctx.restore();
    dirtyFlag = false;
  }

  var wasAnimating = false;
  function loop() {
    // 有动画在跑就每帧重画；动画刚结束那一帧也要补画一次，
    // 否则最后停在「遮罩还剩一点」的中间帧（整屏发白）
    var animating = !!(FX && FX.busy());
    if (dirtyFlag || animating || wasAnimating) render();
    wasAnimating = animating;
    requestAnimationFrame(loop);
  }

  /* ---------------- 输入 ---------------- */
  function findHit(x, y) {
    for (var i = hits.length - 1; i >= 0; i--) {
      var h = hits[i];
      if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) return h;
    }
    return null;
  }

  var activeHit = null;

  function evPoint(ev) {
    var x = ev.clientX;
    var y = ev.clientY;
    if ((x === undefined || y === undefined) && ev.touches && ev.touches.length) {
      x = ev.touches[0].clientX;
      y = ev.touches[0].clientY;
    }
    if ((x === undefined || y === undefined) && ev.changedTouches && ev.changedTouches.length) {
      x = ev.changedTouches[0].clientX;
      y = ev.changedTouches[0].clientY;
    }
    return { x: x || 0, y: y || 0 };
  }

  function onDown(ev) {
    var q = evPoint(ev);
    var p = toDesign(q.x, q.y);
    var h = findHit(p.x, p.y);
    activeHit = h ? h.id : null;
    st.pressed = activeHit;
    dirty();
  }

  function onUp(ev) {
    if (!activeHit) return;
    var q = evPoint(ev);
    var p = toDesign(q.x, q.y);
    ev.preventDefault && ev.preventDefault();
    var h = findHit(p.x, p.y);
    var id = activeHit;
    activeHit = null;
    st.pressed = null;
    if (h && h.id === id) act(id);
    // 首页点空白处也开一局（一键游戏的常见手感，也让自动化/真机好点）
    else if (!h && st.screen === 'home' && st.consent) act('start');
    else dirty();
  }

  /* ---------------- 生命周期 ---------------- */
  function mount() {
    resize();
    prepareHome();
    if (typeof window !== 'undefined' && window.addEventListener) {
      window.addEventListener('resize', function () { resize(); dirty(); });
    }
    if (platform.onResize) platform.onResize(function () { resize(); dirty(); });

    if (typeof window !== 'undefined' && window.PointerEvent) {
      canvas.addEventListener('pointerdown', onDown);
      canvas.addEventListener('pointerup', onUp);
      canvas.addEventListener('pointercancel', function () { activeHit = null; st.pressed = null; dirty(); });
    } else {
      canvas.addEventListener('touchstart', onDown);
      canvas.addEventListener('touchend', onUp);
      canvas.addEventListener('touchcancel', function () { activeHit = null; st.pressed = null; dirty(); });
      canvas.addEventListener && canvas.addEventListener('click', function (ev) {
        onDown(ev);
        onUp(ev);
      });
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      // 桌面/网页版：Enter 或空格等于点主按钮（手机上用不到，不影响触屏）
      window.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        if (st.showRules) { st.showRules = false; dirty(); return; }
        if (!st.consent) { act('consent-ok'); return; }
        if (st.screen === 'home') { act('start'); return; }
        if (st.screen === 'win') { act('next'); return; }
        if (st.screen === 'lose') { act('restart'); return; }
      });
    }
    requestAnimationFrame(loop);
    dirty();
  }

  function debugJump(levelId) { beginLevel(levelId); }

  /** 调试/截图用：按见证路径先挖 k 步（走 doCell，所以撤销历史是真的） */
  function debugDigPath(k) {
    var path = (st.level && st.level.path) || [];
    for (var i = 0; i < Math.min(k, path.length); i++) {
      if (st.screen !== 'play' || st.game.status !== 'playing') break;
      doCell(path[i][1]);
    }
    dirty();
  }

  function debugWin() {
    var lv = st.level;
    beginLevel(lv.id);
    var path = lv.path || [];
    for (var i = 0; i < path.length; i++) {
      var ev = RULES.dig(st.game, path[i][1]);
      if (ev.won) { onWin(); return; }
    }
    onWin();
  }

  function debugLose() {
    var lv = st.level;
    beginLevel(lv.id);
    var n = lv.n * lv.n;
    for (var c = 0; c < n; c++) {
      if (st.game.digsLeft <= 0) break;
      if (RULES.isGold(st.game, c)) continue;
      var ev = RULES.dig(st.game, c);
      if (ev.lost) { onLose(); return; }
    }
    while (st.game.digsLeft > 0) {
      var d = RULES.dig(st.game, 0);
      if (d.ok || d.lost) break;
    }
    onLose();
  }

  return {
    mount: mount,
    debugJump: debugJump,
    setFxSpeed: function (v) { if (FX && FX.setSpeed) FX.setSpeed(v); },
    debugDigPath: debugDigPath,
    debugWin: debugWin,
    debugLose: debugLose,
    state: st,
    save: save,
    store: store,
    beginLevel: beginLevel,
    render: render
  };
}

module.exports = { createApp: createApp };

};

  var api = {
    app: req('app.js'),
    ads: req('core/ads.js'),
    rules: req('core/rules.js'),
    save: req('core/save.js'),
    draw: req('ui/draw.js')
  };
  var g = typeof GameGlobal !== 'undefined' ? GameGlobal
    : (typeof window !== 'undefined' ? window : this);
  g.GoldDig = api.app;
  g.GoldDigApi = api;
  g.GoldDigAds = { createAdManager: api.ads.createAdManager,
    mockImpl: api.ads.mockImpl, crazyImpl: api.ads.crazyImpl,
    admobImpl: api.ads.admobImpl, PLACEMENTS: api.ads.PLACEMENTS };
})();