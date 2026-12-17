/**
 * 牛客祈愿 · 配置文件
 * ============================================================
 * 后续要换奖品 / 改数量 / 改席位，只需要改这个文件，不用动其他代码：
 *
 * 1. 换奖品：修改 prizes 数组
 *    - id       : 唯一标识（英文，用于记录统计与库存，不要重复）
 *    - name     : 奖品显示名称
 *    - short    : 顶部「剩余奖品」与底部票根上的简短名称（可省略，省略时用 name）
 *    - rarity   : 稀有度，只能是 3 / 4 / 5（对应揭晓界面的蓝卡 / 紫卡 / 金色大图）
 *    - fx       : 祈愿演出光效，只能是 purple（紫光）/ gold（金光）/ radiance（捕获明光）
 *                 不写时按稀有度兜底：5★=金光，4★=紫光，3★=蓝色流星（紫光素材前段）
 *    - stock    : 该奖品总数量（四人共享，抽完即止）
 *                 抽中概率 = 该奖品当前剩余数量 / 所有剩余奖品总数（每一件奖品被抽中的概率相同）
 *                 例如初始 6 吧唧 + 5 鼠标垫 + 3 帆布袋 = 14 件：概率分别为 6/14、5/14、3/14
 *    - weight   : 仅用于不限量的奖品（不写 stock 时必填），按权重加权随机
 *    - image    : 奖品图片路径（建议透明底 PNG，放在 assets/prizes/ 下）
 *    - desc     : 揭晓界面上的奖品描述
 *    - featured : 设为 true 时作为横幅主推大图（不写则取稀有度最高的奖品）
 *    其余奖品按稀有度降序作为横幅右侧副推展示（最多 2 个）。
 *
 * 2. 改席位：修改 slots 数组（默认 4 个，2×2 展示；改成 2 个就是双人）
 *
 * 3. 可选保底规则：rules（默认不启用；需要时再加）
 *    - fourStarEvery : 全池每 N 抽至少出一个 4★ 及以上
 *    - fiveStarEvery : 全池每 N 抽必出一个 5★（优先级高于四星保底）
 *
 * 4. 换演出视频：修改 videos
 * ============================================================
 */
window.GACHA_CONFIG = {
  title: '牛客祈愿',
  subtitle: 'NOWCODER WISH · 周边限定祈愿',
  poolNote: '四人共享同一奖池 · 每次祈愿随机抽取一件剩余奖品 · 抽完即止',

  /* 祈愿横幅（仿原神祈愿界面的文案，可自由替换） */
  banner: {
    tag: '周边活动祈愿',
    titleAccent: '牛客',
    titleTop: '牛客周边',
    titleBottom: '限定祈愿',
    boostHead: '获取概率提升！',
    boostRibbon: '每 10 次祈愿必出四星或以上物品。',
    bannerDesc: '四名旅行者共享同一奖池，每次祈愿均由加密随机数从剩余奖品中独立抽取。活动限定周边仅可在活动期间通过对应祈愿获得。',
    currency: '纠缠之缘',
    wishLabel: '祈愿1次',
    wishCost: '× 1',
    busyLabel: '祈愿中…',
    busyCost: '星光汇聚中…',
    soldOutLabel: '已抽完',
    soldOutCost: '奖品已领完',
  },

  /* 四个祈愿席位（seat 是席位徽章上的序号，显示在每个席位右上角） */
  slots: [{ seat: '壹' }, { seat: '贰' }, { seat: '叁' }, { seat: '肆' }],

  /* 奖品池：三款牛客周边 + 对应光效 + 默认库存（共 14 件）
   *   帆布袋 = 捕获明光（radiance），库存 3
   *   吧唧（徽章） = 金光（gold），库存 6
   *   鼠标垫 = 紫光（purple），库存 5
   *   每件奖品被抽中的概率相同：初始概率 吧唧 6/14、鼠标垫 5/14、帆布袋 3/14，
   *   每抽走一件后按其剩余数量占比重新计算（抽完即止）
   */
  prizes: [
    {
      id: 'badge',
      name: '牛客纪念徽章',
      short: '吧唧',
      rarity: 5,
      fx: 'gold',
      stock: 6,
      image: 'assets/prizes/badge.png',
      desc: '牛客吉祥物纪念徽章 · 六款随机一款，把幸运别在胸前。',
    },
    {
      id: 'mousepad',
      name: '牛客鼠标垫',
      short: '鼠标垫',
      rarity: 4,
      fx: 'purple',
      stock: 5,
      image: 'assets/prizes/mousepad.png',
      desc: '牛客吉祥物鼠标垫 26×22cm，让每一次移动都精准落点。',
    },
    {
      id: 'tote-bag',
      name: '牛客帆布袋',
      short: '帆布袋',
      rarity: 5,
      fx: 'radiance',
      featured: true,
      stock: 3,
      image: 'assets/prizes/tote-bag.png',
      desc: '牛客吉祥物限定帆布袋，把好运和代码一起装回家。',
    },
  ],

  /* 祈愿演出视频与收尾时间（秒） */
  videos: {
    purple: 'assets/videos/wish-purple.mp4', // 紫光素材：鼠标垫（紫光）完整播放
    gold: 'assets/videos/wish-gold.mp4', // 金光素材：吧唧（金光）完整播放
    radiance: 'assets/videos/wish-radiance.mp4', // 捕获明光素材：帆布袋（明光）完整播放
    timeline: {
      threeStarCutoff: 3.54, // 仅当配置了 3★ 且未写 fx 时生效：在白色闪光帧截断（之后素材会转紫）
      endOffset: 0.05, // 所有视频播放到自然结尾前 0.05 秒收尾，避开片尾残帧，动画完整播完
    },
  },
};
