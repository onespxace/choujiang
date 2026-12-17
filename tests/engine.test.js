const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateConfig,
  weightedPick,
  createEngine,
  createInitialState,
  normalizeState,
  random01,
} = require('../js/engine.js');

function makeConfig(overrides = {}) {
  return {
    prizes: [
      { id: 'badge', name: '牛客纪念徽章', rarity: 3, weight: 70, image: 'assets/prizes/badge.png' },
      { id: 'mousepad', name: '牛客鼠标垫', rarity: 4, weight: 25, image: 'assets/prizes/mousepad.png' },
      { id: 'tote-bag', name: '牛客帆布袋', rarity: 5, weight: 5, image: 'assets/prizes/tote-bag.png' },
    ],
    slots: [{ seat: '壹', name: '旅行者·壹' }],
    rules: { fourStarEvery: 10, fiveStarEvery: 60 },
    ...overrides,
  };
}

/** 依次返回预设随机数，用完后重复最后一个值 */
function seq(values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

/** 可复现的伪随机数生成器 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('validateConfig：合法配置通过校验', () => {
  assert.equal(validateConfig(makeConfig()), true);
});

test('validateConfig：非法配置抛出明确错误', () => {
  assert.throws(() => validateConfig(null), /配置/);
  assert.throws(() => validateConfig(makeConfig({ prizes: [] })), /prizes/);
  assert.throws(
    () => validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 3, weight: 0 }] })),
    /weight/,
  );
  assert.throws(
    () => validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 2, weight: 1 }] })),
    /rarity/,
  );
  assert.throws(
    () =>
      validateConfig(
        makeConfig({
          prizes: [
            { id: 'a', name: 'A', rarity: 3, weight: 1 },
            { id: 'a', name: 'B', rarity: 4, weight: 1 },
          ],
        }),
      ),
    /重复/,
  );
  assert.throws(
    () => validateConfig(makeConfig({ rules: { fourStarEvery: -1, fiveStarEvery: 60 } })),
    /fourStarEvery/,
  );
  assert.throws(
    () => validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 5, weight: 1, fx: 'blue' }] })),
    /fx/,
  );
  assert.throws(
    () => validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 5, weight: 1, stock: 1.5 }] })),
    /stock/,
  );
  assert.throws(
    () => validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 5, weight: 1, stock: -1 }] })),
    /stock/,
  );
  // 有 stock 时 weight 可省略；两者都没有则报错
  assert.equal(validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 5, stock: 2 }] })), true);
  assert.throws(() => validateConfig(makeConfig({ prizes: [{ id: 'a', name: 'A', rarity: 5 }] })), /weight/);
  assert.throws(() => validateConfig(makeConfig({ slots: [] })), /slots/);
});

test('weightedPick：按权重命中且边界正确', () => {
  const items = [
    { id: 'a', weight: 70 },
    { id: 'b', weight: 25 },
    { id: 'c', weight: 5 },
  ];
  assert.equal(weightedPick(items, () => 0).id, 'a');
  assert.equal(weightedPick(items, () => 0.6999).id, 'a');
  assert.equal(weightedPick(items, () => 0.7).id, 'b');
  assert.equal(weightedPick(items, () => 0.9499).id, 'b');
  assert.equal(weightedPick(items, () => 0.95).id, 'c');
  assert.equal(weightedPick(items, () => 0.9999999).id, 'c');
  assert.throws(() => weightedPick([], () => 0), /为空/);
});

test('draw：累计次数、奖品计数与抽卡序号', () => {
  const engine = createEngine(makeConfig({ rules: { fourStarEvery: 0, fiveStarEvery: 0 } }), null, () => 0);
  const r1 = engine.draw();
  assert.equal(r1.prize.id, 'badge');
  assert.equal(r1.rarity, 3);
  assert.equal(r1.drawIndex, 1);
  assert.equal(r1.isPity, null);
  const r2 = engine.draw();
  assert.equal(r2.drawIndex, 2);
  assert.equal(engine.state.totalDraws, 2);
  assert.equal(engine.state.counts.badge, 2);
  assert.equal(engine.state.counts['tote-bag'], 0);
});

test('四星保底：第 N 次必出 4★ 及以上并重置计数', () => {
  const config = makeConfig({ rules: { fourStarEvery: 3, fiveStarEvery: 0 } });
  const engine = createEngine(config, null, () => 0); // 恒选权重池第一项

  assert.equal(engine.draw().prize.id, 'badge');
  assert.equal(engine.state.pity4, 1);
  assert.equal(engine.draw().prize.id, 'badge');
  assert.equal(engine.state.pity4, 2);

  const pityDraw = engine.draw(); // 第 3 抽触发保底
  assert.equal(pityDraw.isPity, 4);
  assert.ok(pityDraw.rarity >= 4);
  assert.equal(pityDraw.prize.id, 'mousepad');
  assert.equal(engine.state.pity4, 0);
  assert.equal(engine.getPity().toFour, 3);
  assert.equal(engine.getPity().toFive, null);
});

test('四星保底：抽到 5★ 同样重置四星计数', () => {
  const config = makeConfig({ rules: { fourStarEvery: 3, fiveStarEvery: 0 } });
  // 第 1 抽：rng=0.99 → tote-bag(5★)
  const engine = createEngine(config, null, seq([0.99, 0, 0, 0, 0]));
  const first = engine.draw();
  assert.equal(first.prize.id, 'tote-bag');
  assert.equal(engine.state.pity4, 0);
  assert.equal(engine.state.pity5, 0);
  engine.draw();
  engine.draw();
  assert.equal(engine.state.pity4, 2);
  const forced = engine.draw();
  assert.equal(forced.isPity, 4);
  assert.ok(forced.rarity >= 4);
});

test('五星保底：第 N 次必出 5★，且优先级高于四星保底', () => {
  const config = makeConfig({ rules: { fourStarEvery: 2, fiveStarEvery: 2 } });
  const engine = createEngine(config, null, () => 0);
  assert.equal(engine.draw().prize.id, 'badge');
  const second = engine.draw();
  assert.equal(second.isPity, 5);
  assert.equal(second.prize.id, 'tote-bag');
  assert.equal(engine.state.pity5, 0);
  assert.equal(engine.state.pity4, 0);
});

test('保底降级：奖池缺少对应稀有度时回退到普通抽取', () => {
  const config = makeConfig({
    prizes: [
      { id: 'badge', name: '徽章', rarity: 3, weight: 70 },
      { id: 'mousepad', name: '鼠标垫', rarity: 4, weight: 25 },
    ],
    rules: { fourStarEvery: 0, fiveStarEvery: 2 },
  });
  const engine = createEngine(config, null, () => 0);
  engine.draw();
  const second = engine.draw();
  assert.equal(second.isPity, null);
  assert.equal(second.prize.id, 'badge');
});

test('关闭保底：永不强制，isPity 恒为 null', () => {
  const config = makeConfig({ rules: { fourStarEvery: 0, fiveStarEvery: 0 } });
  const engine = createEngine(config, null, () => 0);
  for (let i = 0; i < 50; i++) {
    const r = engine.draw();
    assert.equal(r.isPity, null);
    assert.equal(r.prize.id, 'badge');
  }
  assert.equal(engine.getPity().toFour, null);
  assert.equal(engine.getPity().toFive, null);
});

test('演出光效 fx：明光奖品必触发明光，金光/紫光不触发', () => {
  const config = makeConfig({
    prizes: [
      { id: 'p-purple', name: '紫光奖', rarity: 4, weight: 10, fx: 'purple' },
      { id: 'p-gold', name: '金光奖', rarity: 5, weight: 10, fx: 'gold' },
      { id: 'p-radiance', name: '明光奖', rarity: 5, weight: 10, fx: 'radiance' },
    ],
    rules: { fourStarEvery: 0, fiveStarEvery: 0 },
  });
  // 每次抽取只消耗 1 个随机数：0.1→紫光(0~10) / 0.5→金光(10~20) / 0.9→明光(20~30)
  const engine = createEngine(config, null, seq([0.1, 0.5, 0.9]));
  const purple = engine.draw();
  assert.equal(purple.prize.id, 'p-purple');
  assert.equal(purple.fx, 'purple');
  assert.equal(purple.radiance, false);
  const gold = engine.draw();
  assert.equal(gold.prize.id, 'p-gold');
  assert.equal(gold.fx, 'gold');
  assert.equal(gold.radiance, false);
  const radiance = engine.draw();
  assert.equal(radiance.prize.id, 'p-radiance');
  assert.equal(radiance.fx, 'radiance');
  assert.equal(radiance.radiance, true);
});

function loadProductionConfig() {
  global.window = {};
  delete require.cache[require.resolve('../js/config.js')];
  require('../js/config.js');
  const cfg = global.window.GACHA_CONFIG;
  delete global.window;
  return cfg;
}

test('正式配置：帆布袋=明光、吧唧=金光、鼠标垫=紫光，默认库存 6/5/3', () => {
  const cfg = loadProductionConfig();
  assert.equal(validateConfig(cfg), true);
  const fxMap = {};
  const stockMap = {};
  cfg.prizes.forEach((p) => {
    fxMap[p.id] = p.fx;
    stockMap[p.id] = p.stock;
  });
  assert.deepEqual(fxMap, { badge: 'gold', mousepad: 'purple', 'tote-bag': 'radiance' });
  assert.deepEqual(stockMap, { badge: 6, mousepad: 5, 'tote-bag': 3 });

  // 按剩余数量占比随机：
  // 第 1 抽 6/14 徽章 · 5/14 鼠标垫 · 3/14 帆布袋 → 0.1*14=1.4 抽中徽章（金光）
  // 第 2 抽剩余 13 件（徽章 5 / 鼠标垫 5 / 帆布袋 3）→ 0.5*13=6.5 抽中鼠标垫（紫光）
  // 第 3 抽剩余 12 件（徽章 5 / 鼠标垫 4 / 帆布袋 3）→ 0.95*12=11.4 抽中帆布袋（明光）
  const engine = createEngine(cfg, null, seq([0.1, 0.5, 0.95]));
  const badge = engine.draw();
  assert.equal(badge.prize.id, 'badge');
  assert.equal(badge.radiance, false);
  assert.equal(badge.fx, 'gold');
  assert.equal(badge.stockLeft, 5);
  const mousepad = engine.draw();
  assert.equal(mousepad.prize.id, 'mousepad');
  assert.equal(mousepad.radiance, false);
  assert.equal(mousepad.fx, 'purple');
  assert.equal(mousepad.stockLeft, 4);
  const bag = engine.draw();
  assert.equal(bag.prize.id, 'tote-bag');
  assert.equal(bag.radiance, true);
  assert.equal(bag.fx, 'radiance');
  assert.equal(bag.stockLeft, 2);
  assert.deepEqual(engine.getRemaining(), {
    total: 11,
    byPrize: { badge: 5, mousepad: 4, 'tote-bag': 2 },
    unlimited: false,
  });
});

test('正式配置：14 件奖品全部抽完后 draw() 返回 null，各奖品恰好抽满库存', () => {
  const cfg = loadProductionConfig();
  const engine = createEngine(cfg, null, mulberry32(20261217));
  const awarded = { badge: 0, mousepad: 0, 'tote-bag': 0 };
  for (let i = 0; i < 14; i++) {
    const r = engine.draw();
    assert.ok(r, '第 ' + (i + 1) + ' 抽应有结果');
    awarded[r.prize.id] += 1;
    assert.ok(engine.state.stock[r.prize.id] >= 0, '库存不能为负');
  }
  assert.deepEqual(awarded, { badge: 6, mousepad: 5, 'tote-bag': 3 });
  assert.equal(engine.getRemaining().total, 0);
  assert.equal(engine.draw(), null);
  assert.equal(engine.state.totalDraws, 14);
});

test('库存概率：按剩余数量占比随机（每件奖品等概率），边界正确', () => {
  const cfg = loadProductionConfig();
  // 初始 14 件：badge 6 (0~6) / mousepad 5 (6~11) / tote-bag 3 (11~14)
  const pickWith = (r) => createEngine(cfg, null, seq([r])).draw().prize.id;
  assert.equal(pickWith(0.0), 'badge');
  assert.equal(pickWith(0.42), 'badge'); // 5.88 < 6
  assert.equal(pickWith(0.45), 'mousepad'); // 6.3
  assert.equal(pickWith(0.78), 'mousepad'); // 10.92 < 11
  assert.equal(pickWith(0.8), 'tote-bag'); // 11.2
  assert.equal(pickWith(0.99), 'tote-bag');
});

test('随机排列：帆布袋不会总留到最后，中奖位置均匀分布在 1~14 抽之间（均值约 7.5）', () => {
  const cfg = loadProductionConfig();
  const engine = createEngine(cfg, null, mulberry32(20261217));
  const pools = 2000;
  let bagPosSum = 0;
  let bagCount = 0;
  const posSum = { badge: 0, mousepad: 0, 'tote-bag': 0 };
  for (let p = 0; p < pools; p++) {
    const fresh = createEngine(cfg, null, mulberry32(1000 + p));
    for (let i = 1; i <= 14; i++) {
      const r = fresh.draw();
      posSum[r.prize.id] += i;
      if (r.prize.id === 'tote-bag') {
        bagPosSum += i;
        bagCount += 1;
      }
    }
  }
  const meanBag = bagPosSum / bagCount;
  assert.ok(Math.abs(meanBag - 7.5) < 0.25, '帆布袋平均中奖位置应接近 7.5，实际 ' + meanBag.toFixed(2));
  // 三类奖品的平均位置都应接近 7.5（说明整池是一个均匀随机排列）
  ['badge', 'mousepad', 'tote-bag'].forEach((id) => {
    const total = id === 'badge' ? pools * 6 : id === 'mousepad' ? pools * 5 : pools * 3;
    const mean = posSum[id] / total;
    assert.ok(Math.abs(mean - 7.5) < 0.3, id + ' 平均位置 ' + mean.toFixed(2));
  });
  // 引擎本身未被污染
  assert.equal(engine.state.totalDraws, 0);
});

test('库存：抽中后库存减 1，库存为 0 的奖品不会再被抽中', () => {
  const config = makeConfig({
    prizes: [
      { id: 'a', name: 'A', rarity: 4, weight: 90, fx: 'purple', stock: 1 },
      { id: 'b', name: 'B', rarity: 5, weight: 10, fx: 'gold', stock: 2 },
    ],
    rules: { fourStarEvery: 0, fiveStarEvery: 0 },
  });
  // 第一次随机数 0.05 本会抽中 a（权重 90），抽完后 a 库存为 0，后续即使随机数很低也只能抽中 b
  const engine = createEngine(config, null, seq([0.05, 0.05, 0.05, 0.5]));
  const r1 = engine.draw();
  assert.equal(r1.prize.id, 'a');
  assert.equal(r1.stockLeft, 0);
  const r2 = engine.draw();
  assert.equal(r2.prize.id, 'b');
  assert.equal(r2.stockLeft, 1);
  const r3 = engine.draw();
  assert.equal(r3.prize.id, 'b');
  assert.equal(r3.stockLeft, 0);
  assert.equal(engine.draw(), null);
  assert.equal(engine.getRemaining().total, 0);
});

test('库存存档：normalizeState 恢复库存并限制在 0 ~ 初始库存之间', () => {
  const config = makeConfig({
    prizes: [
      { id: 'a', name: 'A', rarity: 4, weight: 50, stock: 3 },
      { id: 'b', name: 'B', rarity: 5, weight: 50, stock: 2 },
    ],
  });
  const saved = { totalDraws: 2, counts: { a: 1, b: 1 }, stock: { a: 99, b: 1 } };
  const state = normalizeState(saved, config);
  assert.deepEqual(state.stock, { a: 3, b: 1 });
  const saved2 = { totalDraws: 2, counts: {}, stock: { a: -5, b: 'x' } };
  assert.deepEqual(normalizeState(saved2, config).stock, { a: 0, b: 2 });
  // 外部修改存档对象不影响状态
  assert.equal(saved.stock.a, 99);
  // 存档未带 stock 时按初始库存恢复
  assert.deepEqual(normalizeState({ totalDraws: 1, counts: {} }, config).stock, { a: 3, b: 2 });
});

test('normalizeState：清洗异常存档并按当前奖池过滤', () => {
  const config = makeConfig();
  const dirty = {
    totalDraws: 7.9,
    pity4: 99,
    pity5: -3,
    counts: { badge: 5.8, 'tote-bag': -2, removed: 10, mousepad: 'x' },
  };
  const state = normalizeState(dirty, config);
  assert.equal(state.totalDraws, 7);
  assert.equal(state.pity4, 9);
  assert.equal(state.pity5, 0);
  assert.deepEqual(state.counts, { badge: 5, mousepad: 0, 'tote-bag': 0 });
  assert.equal('removed' in state.counts, false);
  // 不污染传入对象
  assert.equal(dirty.pity4, 99);
  // 空存档返回初始状态（奖品计数按当前奖池补零）
  const emptyState = { totalDraws: 0, pity4: 0, pity5: 0, counts: { badge: 0, mousepad: 0, 'tote-bag': 0 }, stock: {} };
  assert.deepEqual(normalizeState(undefined, config), emptyState);
  assert.deepEqual(normalizeState('broken', config), emptyState);
  assert.deepEqual(createInitialState(config), emptyState);
});

test('createEngine：从存档恢复并延续保底', () => {
  const config = makeConfig({ rules: { fourStarEvery: 3, fiveStarEvery: 0 } });
  const saved = { totalDraws: 2, pity4: 2, pity5: 2, counts: { badge: 2 } };
  const engine = createEngine(config, saved, () => 0);
  assert.equal(engine.state.counts.badge, 2);
  assert.equal(engine.state.totalDraws, 2);
  const r = engine.draw();
  assert.equal(r.isPity, 4);
  assert.equal(r.drawIndex, 3);
  // 外部修改存档对象不影响引擎
  assert.equal(saved.totalDraws, 2);
});

test('权重分布：两万次抽取的频率接近配置权重', () => {
  const config = makeConfig({ rules: { fourStarEvery: 0, fiveStarEvery: 0 } });
  const engine = createEngine(config, null, mulberry32(20261217));
  const n = 20000;
  const freq = { badge: 0, mousepad: 0, 'tote-bag': 0 };
  for (let i = 0; i < n; i++) freq[engine.draw().prize.id]++;
  assert.ok(Math.abs(freq.badge / n - 0.7) < 0.015, `badge ${freq.badge / n}`);
  assert.ok(Math.abs(freq.mousepad / n - 0.25) < 0.015, `mousepad ${freq.mousepad / n}`);
  assert.ok(Math.abs(freq['tote-bag'] / n - 0.05) < 0.01, `tote-bag ${freq['tote-bag'] / n}`);
});

test('默认随机源 random01：取值在 [0,1) 内且由加密随机数生成', () => {
  const values = [];
  for (let i = 0; i < 2000; i++) values.push(random01());
  assert.ok(values.every((v) => typeof v === 'number' && v >= 0 && v < 1));
  assert.ok(new Set(values).size > 1500, '随机值应高度分散');
  assert.ok(typeof crypto.getRandomValues === 'function', 'Node 环境应提供 crypto.getRandomValues');
});

test('共享池：不注入 rng 时默认使用加密随机源，分布接近权重', () => {
  const config = makeConfig({ rules: { fourStarEvery: 0, fiveStarEvery: 0 } });
  const sharedPool = createEngine(config, null); // 四个席位共用同一个实例
  const n = 6000;
  const freq = { badge: 0, mousepad: 0, 'tote-bag': 0 };
  for (let i = 0; i < n; i++) freq[sharedPool.draw().prize.id]++;
  assert.ok(Math.abs(freq.badge / n - 0.7) < 0.03, `badge ${freq.badge / n}`);
  assert.ok(Math.abs(freq.mousepad / n - 0.25) < 0.025, `mousepad ${freq.mousepad / n}`);
  assert.ok(Math.abs(freq['tote-bag'] / n - 0.05) < 0.015, `tote-bag ${freq['tote-bag'] / n}`);
});
