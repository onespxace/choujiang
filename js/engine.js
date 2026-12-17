/**
 * 抽奖引擎（纯逻辑，不依赖 DOM）
 * 浏览器中挂载为 window.GachaEngine；Node 中通过 module.exports 引入以便测试。
 *
 * 共享池：应用里只创建一个引擎实例供四个席位共用（一个池子），每次 draw() 同步完成，
 * 随机数来自 crypto.getRandomValues，保证并发点击时结果也各自独立、不会被抢占或重复。
 *
 * 规则：
 *  - 库存（可选）：奖品配置 stock 表示剩余数量，抽中后库存减 1；库存为 0 的奖品不会再被抽中；
 *    全部抽完时 draw() 返回 null。未配置 stock 的奖品视为不限量。
 *  - 普通抽取：有库存的奖品按「剩余数量占比」随机（每一件剩余奖品被抽中的概率相同，
 *    例如 6 吧唧 + 5 鼠标垫 + 3 帆布袋 时概率分别为 6/14、5/14、3/14，抽掉一件后按剩余数量重新计算）；
 *    不限量奖品按 weight 加权随机
 *  - 四星保底（可选）：连续 fourStarEvery 次未出 4★ 及以上时，下一次必出 4★ 及以上
 *  - 五星保底（可选）：连续 fiveStarEvery 次未出 5★ 时，下一次必出 5★（优先于四星保底）
 *  - 演出类型：由奖品自身的 fx 字段决定（'radiance' 明光 / 'gold' 金光 / 'purple' 紫光），
 *    抽中 fx 为 'radiance' 的奖品时 result.radiance 为 true
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.GachaEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_RULES = { fourStarEvery: 0, fiveStarEvery: 0 };
  const VALID_FX = ['purple', 'gold', 'radiance'];
  const TWO_POW_26 = 67108864;
  const TWO_POW_53 = 9007199254740992;

  function isFiniteNumber(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  /**
   * 默认随机源：优先使用 Web Crypto（crypto.getRandomValues）生成均匀的 [0, 1) 浮点数，
   * 保证每一次祈愿结果都由加密级随机数独立产生；环境不支持时退回 Math.random。
   */
  function random01() {
    const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
      const buf = new Uint32Array(2);
      cryptoObj.getRandomValues(buf);
      const high = buf[0] >>> 5; // 27 位
      const low = buf[1] >>> 6; // 26 位
      return (high * TWO_POW_26 + low) / TWO_POW_53;
    }
    return Math.random();
  }

  function fail(message) {
    throw new Error('奖品配置错误：' + message);
  }

  /**
   * 校验配置，非法时抛出带中文说明的错误
   */
  function validateConfig(config) {
    if (!config || typeof config !== 'object') fail('配置必须是一个对象');
    if (!Array.isArray(config.prizes) || config.prizes.length === 0) {
      fail('prizes 必须是非空数组，至少配置一个奖品');
    }
    const seen = new Set();
    config.prizes.forEach(function (prize, index) {
      const at = 'prizes[' + index + '] ';
      if (!prize || typeof prize !== 'object') fail(at + '必须是对象');
      if (typeof prize.id !== 'string' || prize.id.trim() === '') fail(at + '缺少有效的 id');
      if (seen.has(prize.id)) fail('奖品 id 重复：' + prize.id);
      seen.add(prize.id);
      if (typeof prize.name !== 'string' || prize.name.trim() === '') fail(at + '缺少奖品名称 name');
      if ([3, 4, 5].indexOf(prize.rarity) === -1) {
        fail('奖品 "' + prize.id + '" 的 rarity 只能是 3、4 或 5');
      }
      const stocked = hasStock(prize);
      if (stocked) {
        if (!isFiniteNumber(prize.stock) || prize.stock < 0 || Math.floor(prize.stock) !== prize.stock) {
          fail('奖品 "' + prize.id + '" 的 stock 必须是不小于 0 的整数');
        }
      }
      // 配置了 stock 的奖品按剩余数量占比随机，weight 可省略；不限量奖品必须配置 weight
      if (prize.weight !== undefined) {
        if (!isFiniteNumber(prize.weight) || prize.weight <= 0) {
          fail('奖品 "' + prize.id + '" 的 weight 必须是大于 0 的数字');
        }
      } else if (!stocked) {
        fail('奖品 "' + prize.id + '" 需要配置 weight（或配置 stock 按剩余数量等概率抽取）');
      }
      if (prize.image !== undefined && typeof prize.image !== 'string') {
        fail('奖品 "' + prize.id + '" 的 image 必须是图片路径字符串');
      }
      if (prize.fx !== undefined && VALID_FX.indexOf(prize.fx) === -1) {
        fail('奖品 "' + prize.id + '" 的 fx 只能是 purple、gold 或 radiance');
      }
    });
    if (config.slots !== undefined) {
      if (!Array.isArray(config.slots) || config.slots.length === 0) {
        fail('slots 必须是非空数组（至少一个祈愿席位）');
      }
    }
    const rules = config.rules;
    if (rules !== undefined) {
      if (!rules || typeof rules !== 'object') fail('rules 必须是对象');
      ['fourStarEvery', 'fiveStarEvery'].forEach(function (key) {
        if (rules[key] !== undefined && rules[key] !== null) {
          if (!isFiniteNumber(rules[key]) || rules[key] < 0) {
            fail('rules.' + key + ' 必须是不小于 0 的数字');
          }
        }
      });
    }
    return true;
  }

  function readRules(config) {
    const r = (config && config.rules) || {};
    const nonNeg = function (v) {
      return isFiniteNumber(v) && v > 0 ? Math.floor(v) : 0;
    };
    return {
      fourStarEvery: nonNeg(r.fourStarEvery),
      fiveStarEvery: nonNeg(r.fiveStarEvery),
    };
  }

  function toNonNegInt(value) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** 奖品是否配置了有限库存（stock 为不小于 0 的整数） */
  function hasStock(prize) {
    return !!prize && prize.stock !== undefined && prize.stock !== null;
  }

  function createInitialState(config) {
    const counts = {};
    const stock = {};
    if (config && Array.isArray(config.prizes)) {
      config.prizes.forEach(function (prize) {
        counts[prize.id] = 0;
        if (hasStock(prize)) stock[prize.id] = Math.floor(prize.stock);
      });
    }
    return { totalDraws: 0, pity4: 0, pity5: 0, counts: counts, stock: stock };
  }

  /**
   * 把任意来源（localStorage）的存档清洗成合法状态，并按当前奖池过滤奖品计数 / 恢复库存
   */
  function normalizeState(saved, config) {
    const state = createInitialState(config);
    const rules = readRules(config);
    const src = saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : null;
    if (!src) return state;

    state.totalDraws = toNonNegInt(src.totalDraws);
    const pity4 = toNonNegInt(src.pity4);
    const pity5 = toNonNegInt(src.pity5);
    state.pity4 = rules.fourStarEvery > 0 ? Math.min(pity4, rules.fourStarEvery - 1) : 0;
    state.pity5 = rules.fiveStarEvery > 0 ? Math.min(pity5, rules.fiveStarEvery - 1) : 0;

    const savedCounts = src.counts && typeof src.counts === 'object' && !Array.isArray(src.counts) ? src.counts : {};
    const savedStock = src.stock && typeof src.stock === 'object' && !Array.isArray(src.stock) ? src.stock : {};
    const prizes = config && Array.isArray(config.prizes) ? config.prizes : [];
    prizes.forEach(function (prize) {
      state.counts[prize.id] = toNonNegInt(savedCounts[prize.id]);
      if (hasStock(prize)) {
        const initial = Math.floor(prize.stock);
        const rawRest = savedStock[prize.id];
        const rest =
          rawRest === undefined || rawRest === null || !Number.isFinite(Number(rawRest))
            ? initial
            : toNonNegInt(rawRest);
        state.stock[prize.id] = Math.min(rest, initial);
      }
    });
    return state;
  }

  /**
   * 按权重随机挑选一项
   * @param {Array} items 候选项
   * @param {function} [rng] 随机数函数
   * @param {function} [weightOf] 自定义权重函数（默认取 item.weight）
   */
  function weightedPick(items, rng, weightOf) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('奖品池为空，无法抽取');
    }
    const random = typeof rng === 'function' ? rng : random01;
    const getWeight =
      typeof weightOf === 'function'
        ? weightOf
        : function (item) {
            return item.weight;
          };
    let total = 0;
    for (let i = 0; i < items.length; i++) total += getWeight(items[i]);

    let roll = Number(random()) * total;
    if (!(roll >= 0)) roll = 0;
    if (roll >= total) roll = total - 1e-9;

    for (let i = 0; i < items.length; i++) {
      roll -= getWeight(items[i]);
      if (roll < 0) return items[i];
    }
    return items[items.length - 1];
  }

  /**
   * 创建一位旅行者的抽卡引擎
   * @param {object} config 奖品配置（需包含 prizes / rules）
   * @param {object} [savedState] 历史存档
   * @param {function} [rng] 随机数函数（默认 Math.random，测试时可注入）
   */
  function createEngine(config, savedState, rng) {
    validateConfig(config);
    const rules = readRules(config);
    const random = typeof rng === 'function' ? rng : random01;
    const state = normalizeState(savedState, config);

    function eligiblePrizes() {
      return config.prizes.filter(function (p) {
        return !hasStock(p) || (state.stock[p.id] || 0) > 0;
      });
    }

    /** 有效权重：有库存的奖品 = 剩余数量（每件奖品等概率），不限量奖品 = 配置的 weight */
    function effectiveWeight(prize) {
      return hasStock(prize) ? Math.max(0, state.stock[prize.id] || 0) : Number(prize.weight);
    }

    function draw() {
      const eligible = eligiblePrizes();
      if (eligible.length === 0) return null; // 所有奖品都抽完了

      const next5 = state.pity5 + 1;
      const next4 = state.pity4 + 1;
      let isPity = null;
      let pool = eligible;

      if (rules.fiveStarEvery > 0 && next5 >= rules.fiveStarEvery) {
        const fiveStarPool = eligible.filter(function (p) { return p.rarity === 5; });
        if (fiveStarPool.length > 0) {
          pool = fiveStarPool;
          isPity = 5;
        }
      }
      if (isPity === null && rules.fourStarEvery > 0 && next4 >= rules.fourStarEvery) {
        const fourPlusPool = eligible.filter(function (p) { return p.rarity >= 4; });
        if (fourPlusPool.length > 0) {
          pool = fourPlusPool;
          isPity = 4;
        }
      }

      const prize = weightedPick(pool, random, effectiveWeight);

      if (hasStock(prize)) state.stock[prize.id] = Math.max(0, (state.stock[prize.id] || 0) - 1);
      state.totalDraws += 1;
      state.counts[prize.id] = (state.counts[prize.id] || 0) + 1;
      state.pity4 = prize.rarity >= 4 ? 0 : next4;
      state.pity5 = prize.rarity >= 5 ? 0 : next5;

      return {
        prize: prize,
        rarity: prize.rarity,
        fx: prize.fx || null,
        isPity: isPity,
        radiance: prize.fx === 'radiance',
        drawIndex: state.totalDraws,
        stockLeft: hasStock(prize) ? state.stock[prize.id] : null,
      };
    }

    /** 剩余库存：total 为所有有限库存奖品之和；存在不限量奖品时 total 为 Infinity */
    function getRemaining() {
      const byPrize = {};
      let total = 0;
      let unlimited = false;
      config.prizes.forEach(function (p) {
        if (hasStock(p)) {
          const left = state.stock[p.id] || 0;
          byPrize[p.id] = left;
          total += left;
        } else {
          unlimited = true;
        }
      });
      return { total: unlimited ? Infinity : total, byPrize: byPrize, unlimited: unlimited };
    }

    function getPity() {
      return {
        pity4: state.pity4,
        pity5: state.pity5,
        fourStarEvery: rules.fourStarEvery,
        fiveStarEvery: rules.fiveStarEvery,
        toFour: rules.fourStarEvery > 0 ? Math.max(0, rules.fourStarEvery - state.pity4) : null,
        toFive: rules.fiveStarEvery > 0 ? Math.max(0, rules.fiveStarEvery - state.pity5) : null,
      };
    }

    return {
      state: state,
      rules: rules,
      draw: draw,
      getRemaining: getRemaining,
      getPity: getPity,
    };
  }

  return {
    validateConfig: validateConfig,
    weightedPick: weightedPick,
    createEngine: createEngine,
    createInitialState: createInitialState,
    normalizeState: normalizeState,
    random01: random01,
  };
});
