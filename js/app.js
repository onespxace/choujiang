/**
 * 主程序：构建四个仿原神祈愿界面席位，处理抽取、音效开关、重置与本地持久化
 *
 * 共享奖池：四个席位共用同一个抽奖引擎（state.pool）与同一份库存，
 * 每次点击都从这一个池子里同步抽取一件仍有库存的奖品，随机数由加密随机源产生；
 * 每个席位只记录自己的祈愿次数（显示在横幅左下角）。
 * 剩余奖品数量只在页面顶部显示一组，不在每个席位框里重复。
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'nowcoder-genshin-wish';
  const LEGACY_KEY = 'nowcoder-genshin-wish:v1';
  const SEAT_FALLBACK = ['壹', '贰', '叁', '肆', '伍', '陆', '柒', '捌'];
  const DEFAULT_SLOTS = [{ seat: '壹' }, { seat: '贰' }, { seat: '叁' }, { seat: '肆' }];
  const STAR_SHAPE =
    'M12 1.2c1 6.1 3.7 8.8 9.8 9.8-6.1 1-8.8 3.7-9.8 9.8-1-6.1-3.7-8.8-9.8-9.8 6.1-1 8.8-3.7 9.8-9.8z';
  const FX_RIBBON = { radiance: '捕获明光', gold: '金光', purple: '紫光' };
  const FATE_ICON = 'assets/icons/intertwined-fate.png';

  const state = {
    config: null,
    slots: [],
    pool: null, // 四人共享的奖池引擎
    soundOn: true,
    inventoryMap: {},
    unrevealed: {}, // 已抽取但还没揭晓的奖品数量：期间顶部剩余数量保持不变，避免剧透
    settingsRows: [],
    settingsOpen: false,
    settingsLastFocus: null,
  };
  let toastTimer = 0;

  function esc(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toNonNegInt(value) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function hasStock(prize) {
    return !!prize && prize.stock !== undefined && prize.stock !== null;
  }

  function starText(rarity) {
    let s = '';
    for (let i = 0; i < rarity; i++) s += '★';
    return s;
  }

  function starSvg(className) {
    return '<svg class="' + className + '" viewBox="0 0 24 24" aria-hidden="true"><path d="' + STAR_SHAPE + '" fill="currentColor"/></svg>';
  }

  /** 纠缠之缘图标：来自开源项目 onespxace/genshenqiyuan 的素材（ggg.png） */
  function fateIconHtml() {
    return '<img class="fate-icon" src="' + FATE_ICON + '" alt="" draggable="false">';
  }

  function loadSaved() {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        if (data && typeof data === 'object' && data.version === 3) return data;
        // 旧版存档（v2 及更早）只沿用音效开关
        if (data && typeof data === 'object' && typeof data.sound === 'boolean') return { sound: data.sound };
      }
      const legacyRaw = window.localStorage.getItem(LEGACY_KEY);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        if (legacy && typeof legacy === 'object' && typeof legacy.sound === 'boolean') return { sound: legacy.sound };
      }
    } catch (e) {
      /* ignore */
    }
    return null;
  }

  function persist() {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          version: 3,
          sound: state.soundOn,
          pool: state.pool.state,
          slots: state.slots.map(function (s) { return { draws: s.draws }; }),
        }),
      );
      window.localStorage.removeItem(LEGACY_KEY);
    } catch (e) {
      /* 无痕模式等场景写入失败时忽略，不影响抽奖 */
    }
  }

  function normalizeSlotRecord(rec) {
    return { draws: toNonNegInt(rec && rec.draws) };
  }

  function showToast(text) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = text;
    el.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('is-show');
    }, 2200);
  }

  function renderFatal(error) {
    const app = document.getElementById('app');
    if (!app) return;
    app.innerHTML =
      '<div class="fatal">' +
      '<h2>配置有误，无法启动</h2>' +
      '<p>' + esc(error && error.message ? error.message : String(error)) + '</p>' +
      '<p class="fatal-tip">请检查 js/config.js 中的 prizes / slots 配置后刷新页面。</p>' +
      '</div>';
  }

  function heroImageHtml(prize) {
    if (!prize.image) return '';
    return '<img class="hero-img" src="' + esc(prize.image) + '" alt="' + esc(prize.name) + '" draggable="false">';
  }

  function sideItemHtml(prize) {
    const initial = (prize.name || '?').trim().charAt(0) || '?';
    const img = prize.image
      ? '<img class="side-img" src="' + esc(prize.image) + '" alt="' + esc(prize.name) + '" draggable="false">'
      : '';
    return (
      '<div class="side-item rarity-' + prize.rarity + (prize.image ? '' : ' is-empty') + '">' +
      '<span class="side-up">UP!</span>' +
      img +
      '<span class="side-initial" data-initial="' + esc(initial) + '" aria-hidden="true"></span>' +
      '<div class="side-cap"><span class="stars">' + starText(prize.rarity) + '</span><span class="side-name">' + esc(prize.name) + '</span></div>' +
      '</div>'
    );
  }

  function inventoryItemHtml(prize) {
    const initial = (prize.name || '?').trim().charAt(0) || '?';
    const img = prize.image ? '<img src="' + esc(prize.image) + '" alt="">' : '';
    return (
      '<span class="inv-item rarity-' + prize.rarity + '" data-prize="' + esc(prize.id) + '" title="' + esc(prize.name) + '">' +
      '<span class="inv-thumb' + (prize.image ? '' : ' is-empty') + '" data-initial="' + esc(initial) + '">' + img + '</span>' +
      '<span class="inv-name">' + esc(prize.short || prize.name) + '</span>' +
      '<span class="inv-count">×0</span>' +
      '</span>'
    );
  }

  function wireImageFallback(scope) {
    const imgs = scope.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i++) {
      imgs[i].addEventListener('error', function () {
        const wrap = this.closest('.hero-item, .side-item, .inv-thumb, .currency, .settings-thumb');
        if (wrap) wrap.classList.add('is-empty');
        this.style.visibility = 'hidden';
      });
    }
  }

  /**
   * 对外展示的剩余数量 = 奖池实际剩余 + 已抽中但尚未揭晓的数量
   * （抽中时库存就已从奖池扣除，但界面要等该席位揭晓奖品后才扣减，避免动画一开始就剧透）
   */
  function displayedRemaining() {
    const actual = state.pool.getRemaining();
    const byPrize = {};
    let total = 0;
    state.config.prizes.forEach(function (prize) {
      if (!hasStock(prize)) return;
      const shown = (actual.byPrize[prize.id] || 0) + (state.unrevealed[prize.id] || 0);
      byPrize[prize.id] = shown;
      total += shown;
    });
    return { total: actual.unlimited ? Infinity : total, byPrize: byPrize, unlimited: actual.unlimited };
  }

  function isSoldOut() {
    return displayedRemaining().total <= 0;
  }

  /** 按共享库存刷新所有席位的祈愿按钮空闲状态（抽完时变为「已抽完」并禁用） */
  function applyWishIdle(slot) {
    const banner = state.config.banner || {};
    const soldOut = isSoldOut();
    slot.els.wishBtn.disabled = soldOut;
    slot.els.wishBtn.classList.remove('is-busy');
    slot.els.wishBtn.classList.toggle('is-sold-out', soldOut);
    slot.article.classList.remove('is-drawing');
    slot.els.wishMain.textContent = soldOut ? banner.soldOutLabel || '已抽完' : banner.wishLabel || '祈愿1次';
    slot.els.wishCostText.textContent = soldOut ? banner.soldOutCost || '奖品已领完' : banner.wishCost || '× 1';
  }

  function setWishBusy(slot, busy) {
    const banner = state.config.banner || {};
    if (!busy) {
      applyWishIdle(slot);
      return;
    }
    slot.els.wishBtn.disabled = true;
    slot.els.wishBtn.classList.remove('is-sold-out');
    slot.els.wishBtn.classList.add('is-busy');
    slot.article.classList.add('is-drawing');
    slot.els.wishMain.textContent = banner.busyLabel || '祈愿中…';
    slot.els.wishCostText.textContent = banner.busyCost || '星光汇聚中…';
  }

  function refreshStats() {
    state.slots.forEach(function (slot) {
      slot.els.draws.textContent = String(slot.draws);
    });
  }

  /** 刷新页面顶部的「剩余奖品」一组显示，并同步各席位按钮状态 */
  function refreshInventory(bumpId) {
    const remaining = displayedRemaining();
    state.config.prizes.forEach(function (prize) {
      const item = state.inventoryMap[prize.id];
      if (!item) return;
      const left = hasStock(prize) ? remaining.byPrize[prize.id] || 0 : Infinity;
      item.count.textContent = '×' + (left === Infinity ? '∞' : left);
      item.root.classList.toggle('is-empty', left === 0);
      if (bumpId === prize.id) {
        item.root.classList.remove('bump');
        void item.root.offsetWidth;
        item.root.classList.add('bump');
      }
    });
    state.slots.forEach(function (slot) {
      if (!slot.drawing) applyWishIdle(slot);
    });
  }

  function buildInventory() {
    const list = document.getElementById('inventory-list');
    if (!list) return;
    list.innerHTML = state.config.prizes.map(inventoryItemHtml).join('');
    state.inventoryMap = {};
    const nodes = list.querySelectorAll('.inv-item');
    for (let i = 0; i < nodes.length; i++) {
      state.inventoryMap[nodes[i].dataset.prize] = {
        root: nodes[i],
        count: nodes[i].querySelector('.inv-count'),
      };
    }
    wireImageFallback(list);
  }

  function onWishClick(slot) {
    if (slot.drawing || !slot.stage.isIdle()) return;
    if (isSoldOut()) {
      showToast('所有奖品已被抽完啦');
      return;
    }
    slot.drawing = true;
    setWishBusy(slot, true);
    if (window.GameSound) window.GameSound.click();

    // 从四人共享的奖池里同步抽取一件仍有库存的奖品（加密随机数），本次结果归属当前席位
    const result = state.pool.draw();
    if (!result) {
      slot.drawing = false;
      setWishBusy(slot, false);
      showToast('奖品正在揭晓中，请稍候');
      return;
    }
    const prizeId = result.prize.id;
    const isNew = state.pool.state.counts[prizeId] === 1; // 全池首次抽中该奖品才显示 NEW
    slot.draws += 1;
    state.unrevealed[prizeId] = (state.unrevealed[prizeId] || 0) + 1;
    persist();
    // 注意：这里不能立刻刷新顶部「剩余奖品」，否则抽奖动画刚开始就剧透了结果；
    // 库存显示统一等到该席位揭晓奖品时（onReveal）再扣减。

    const started = slot.stage.play(Object.assign({}, result, { isNew: isNew }));
    if (!started) {
      state.unrevealed[prizeId] = Math.max(0, (state.unrevealed[prizeId] || 0) - 1);
      slot.drawing = false;
      setWishBusy(slot, false);
    }
  }

  function onAccept(slot) {
    refreshStats();
  }

  function onSlotClosed(slot) {
    slot.drawing = false;
    setWishBusy(slot, false);
  }

  function buildTitleHtml(banner) {
    const titleTop = banner.titleTop || '牛客周边';
    const titleBottom = banner.titleBottom || '限定祈愿';
    const accent =
      typeof banner.titleAccent === 'string' && banner.titleAccent && titleTop.indexOf(banner.titleAccent) === 0
        ? banner.titleAccent
        : '';
    const restTop = accent ? titleTop.slice(accent.length) : titleTop;
    return (
      (accent ? '<span class="t-teal">' + esc(accent) + '</span>' : '') +
      '<span>' + esc(restTop) + '</span>' +
      '<span class="t-line2">' + esc(titleBottom) + '</span>'
    );
  }

  function buildSlot(slotCfg, index, savedSlotRecs) {
    const config = state.config;
    const banner = config.banner || {};
    const seat = (slotCfg && slotCfg.seat) || SEAT_FALLBACK[index % SEAT_FALLBACK.length];
    const record = normalizeSlotRecord(savedSlotRecs[index]);

    // 主推：配置了 featured 的奖品，否则取稀有度最高者；副推：其余奖品按稀有度降序（最多展示 2 个）
    const sorted = config.prizes.slice().sort(function (a, b) { return b.rarity - a.rarity; });
    const featured = sorted.filter(function (p) { return p.featured; })[0];
    const heroPrize = featured || sorted[0];
    const sides = sorted.filter(function (p) { return p !== heroPrize; });
    const visibleSides = sides.slice(0, 2);
    const hiddenSideCount = sides.length - visibleSides.length;

    const heroInitial = (heroPrize.name || '?').trim().charAt(0) || '?';
    const heroRibbon = heroPrize.tagline || FX_RIBBON[heroPrize.fx] || '';
    const sideHtml = visibleSides.map(sideItemHtml).join('');
    const moreHtml = hiddenSideCount > 0 ? '<span class="side-more">另有 ' + hiddenSideCount + ' 款</span>' : '';

    const article = document.createElement('article');
    article.className = 'slot';
    article.dataset.index = String(index);
    article.style.setProperty('--slot-i', String(index));
    article.innerHTML =
      '<div class="slot-frame">' +
      '<div class="sky-bg" aria-hidden="true"><i class="sky-swirl"></i><i class="sky-clouds"></i></div>' +
      '<div class="slot-top">' +
      '<div class="wish-mark">' + starSvg('wish-mark-star') + '<span>祈愿</span></div>' +
      '<div class="top-right">' +
      '<span class="currency" title="' + esc(banner.currency || '纠缠之缘') + '">' + fateIconHtml() + '<b>∞</b></span>' +
      '<span class="seat-badge" title="祈愿席位 ' + esc(seat) + '">' + esc(seat) + '</span>' +
      '</div>' +
      '</div>' +
      '<div class="banner-card">' +
      '<span class="banner-tag">' + starSvg('tag-star') + esc(banner.tag || '周边活动祈愿') + '</span>' +
      '<div class="card-paper">' +
      '<h2 class="banner-title">' + buildTitleHtml(banner) + '</h2>' +
      '<div class="boost-head">' + esc(banner.boostHead || '获取概率提升！') + '</div>' +
      '<div class="boost-ribbon">' + starSvg('ribbon-star') + '<span>' + esc(banner.boostRibbon || '每 10 次祈愿必出四星或以上物品。') + '</span></div>' +
      '<p class="banner-desc">' + esc(banner.bannerDesc || '') + '</p>' +
      '<div class="paper-foot">' +
      '<span class="paper-label">已祈愿</span>' +
      '<span class="paper-value"><b class="draws-num">0</b> 次</span>' +
      '</div>' +
      '</div>' +
      '<div class="banner-art">' +
      '<div class="hero-item rarity-' + heroPrize.rarity + (heroPrize.image ? '' : ' is-empty') + '">' +
      '<div class="hero-halo" aria-hidden="true"></div>' +
      '<div class="hero-rays" aria-hidden="true"></div>' +
      '<div class="hero-magic" aria-hidden="true"><i></i><i></i></div>' +
      '<span class="hero-flag"><b>' + heroPrize.rarity + '★</b> UP!</span>' +
      heroImageHtml(heroPrize) +
      '<span class="hero-initial" data-initial="' + esc(heroInitial) + '" aria-hidden="true"></span>' +
      '<div class="hero-label">' +
      '<div class="hero-name-row">' + starSvg('hero-name-star') + '<span class="hero-name">' + esc(heroPrize.name) + '</span></div>' +
      '<span class="stars">' + starText(heroPrize.rarity) + '</span>' +
      (heroRibbon ? '<span class="hero-ribbon">' + esc(heroRibbon) + '</span>' : '') +
      '</div>' +
      '</div>' +
      '<div class="side-items">' + sideHtml + moreHtml + '</div>' +
      '</div>' +
      '</div>' +
      '<footer class="slot-foot">' +
      '<button type="button" class="wish-btn" data-action="wish" aria-label="祈愿一次">' +
      '<span class="wish-main">' + esc(banner.wishLabel || '祈愿1次') + '</span>' +
      '<span class="wish-cost">' + fateIconHtml() + '<span class="wish-cost-text">' + esc(banner.wishCost || '× 1') + '</span></span>' +
      '</button>' +
      '</footer>' +
      '</div>';

    const slot = {
      index: index,
      seat: seat,
      article: article,
      draws: record.draws,
      stage: null,
      drawing: false,
      els: {
        frame: article.querySelector('.slot-frame'),
        draws: article.querySelector('.draws-num'),
        wishBtn: article.querySelector('.wish-btn'),
        wishMain: article.querySelector('.wish-main'),
        wishCostText: article.querySelector('.wish-cost-text'),
      },
    };

    slot.stage = window.WishStage.create(article, config, {
      onReveal: function (result) {
        // 奖品揭晓的瞬间才扣减顶部剩余数量并播放胶囊变化动画，动画播放期间数字保持不变
        const id = result && result.prize ? result.prize.id : null;
        if (id) {
          const left = (state.unrevealed[id] || 0) - 1;
          if (left > 0) state.unrevealed[id] = left;
          else delete state.unrevealed[id];
        }
        refreshInventory(id);
      },
      onAccept: function () { onAccept(slot); },
      onClosed: function () { onSlotClosed(slot); },
    });

    return slot;
  }

  function updateSoundBtn() {
    const btn = document.getElementById('btn-sound');
    if (btn) {
      btn.classList.toggle('is-off', !state.soundOn);
      btn.setAttribute('aria-pressed', state.soundOn ? 'true' : 'false');
      btn.querySelector('.ghost-label').textContent = state.soundOn ? '音效·开' : '音效·关';
    }
    syncSettingsSound();
  }

  function syncSettingsSound() {
    const sw = document.getElementById('settings-sound');
    if (!sw) return;
    sw.classList.toggle('is-on', state.soundOn);
    sw.setAttribute('aria-checked', state.soundOn ? 'true' : 'false');
  }

  /* ---------------- 设置界面 ---------------- */

  function formatPct(value) {
    return Math.round(value * 10) / 10 + '%';
  }

  function buildSettingsRows() {
    const rowsEl = document.getElementById('settings-rows');
    if (!rowsEl) return;
    state.settingsRows = [];
    rowsEl.innerHTML = state.config.prizes
      .map(function (prize) {
        const initial = (prize.name || '?').trim().charAt(0) || '?';
        const img = prize.image ? '<img src="' + esc(prize.image) + '" alt="" draggable="false">' : '';
        const control = hasStock(prize)
          ? '<div class="stepper">' +
            '<button type="button" class="step-btn" data-step="-1" aria-label="减少一个">−</button>' +
            '<input class="step-input" type="number" min="0" max="9999" step="1" inputmode="numeric" aria-label="' + esc(prize.name) + ' 剩余数量">' +
            '<button type="button" class="step-btn" data-step="1" aria-label="增加一个">＋</button>' +
            '</div>'
          : '<span class="settings-unlimited">不限量</span>';
        return (
          '<div class="settings-row" data-prize="' + esc(prize.id) + '">' +
          '<span class="settings-thumb rarity-' + prize.rarity + (prize.image ? '' : ' is-empty') + '" data-initial="' + esc(initial) + '">' + img + '</span>' +
          '<div class="settings-info">' +
          '<span class="settings-name">' + esc(prize.name) + '</span>' +
          '<span class="settings-meta"><span class="stars">' + starText(prize.rarity) + '</span>' + (prize.short ? '<span>' + esc(prize.short) + '</span>' : '') + '</span>' +
          '</div>' +
          control +
          '<span class="settings-prob" title="当前中奖概率">—</span>' +
          '</div>'
        );
      })
      .join('');
    wireImageFallback(rowsEl);

    const rows = rowsEl.querySelectorAll('.settings-row');
    for (let i = 0; i < rows.length; i++) {
      const root = rows[i];
      const prize = state.config.prizes.filter(function (p) { return p.id === root.dataset.prize; })[0];
      if (!prize) continue;
      const input = root.querySelector('.step-input');
      const prob = root.querySelector('.settings-prob');
      if (input) {
        input.addEventListener('input', function () {
          root.classList.remove('is-invalid');
          updateSettingsPreview();
        });
        const stepBtns = root.querySelectorAll('.step-btn');
        for (let k = 0; k < stepBtns.length; k++) {
          stepBtns[k].addEventListener('click', function () {
            const delta = Number(this.dataset.step) || 0;
            const cur = Number(input.value);
            const base = Number.isFinite(cur) ? Math.floor(cur) : 0;
            input.value = String(Math.min(9999, Math.max(0, base + delta)));
            root.classList.remove('is-invalid');
            updateSettingsPreview();
          });
        }
      }
      state.settingsRows.push({ prize: prize, root: root, input: input, prob: prob });
    }
  }

  /** 按输入框当前数字实时预览：剩余总数与各奖品中奖概率（剩余数量占比） */
  function updateSettingsPreview() {
    let total = 0;
    const values = {};
    state.settingsRows.forEach(function (row) {
      if (!row.input) return;
      const raw = String(row.input.value).trim();
      const num = raw === '' ? NaN : Number(raw);
      const valid = Number.isInteger(num) && num >= 0;
      values[row.prize.id] = valid ? num : 0;
      if (valid) total += num;
    });
    const totalEl = document.getElementById('settings-total');
    if (totalEl) totalEl.textContent = String(total);
    state.settingsRows.forEach(function (row) {
      if (!row.prob) return;
      if (!row.input) {
        row.prob.textContent = '—';
        row.prob.title = '该奖品不限量，按配置权重随机';
        return;
      }
      const v = values[row.prize.id] || 0;
      const pct = total > 0 ? (v / total) * 100 : 0;
      row.prob.textContent = formatPct(pct);
      row.prob.title = '当前中奖概率 ' + formatPct(pct);
    });
  }

  function openSettings() {
    const modal = document.getElementById('settings-modal');
    if (!modal) return;
    const remaining = displayedRemaining(); // 与顶部一致：不提前暴露尚未揭晓的抽奖结果
    state.settingsRows.forEach(function (row) {
      row.root.classList.remove('is-invalid');
      if (!row.input) return;
      const left = remaining.byPrize[row.prize.id];
      row.input.value = String(typeof left === 'number' ? left : 0);
    });
    updateSettingsPreview();
    syncSettingsSound();
    state.settingsLastFocus = document.activeElement;
    state.settingsOpen = true;
    modal.hidden = false;
    const closeBtn = document.getElementById('settings-close');
    if (closeBtn) closeBtn.focus();
  }

  function closeSettings() {
    const modal = document.getElementById('settings-modal');
    if (!modal || !state.settingsOpen) return;
    state.settingsOpen = false;
    modal.hidden = true;
    const last = state.settingsLastFocus;
    state.settingsLastFocus = null;
    if (last && typeof last.focus === 'function' && document.body.contains(last)) last.focus();
  }

  function applySettings() {
    let firstInvalid = null;
    const updates = {};
    state.settingsRows.forEach(function (row) {
      if (!row.input) return;
      const raw = String(row.input.value).trim();
      const num = Number(raw);
      const valid = raw !== '' && Number.isInteger(num) && num >= 0 && num <= 9999;
      row.root.classList.toggle('is-invalid', !valid);
      if (!valid) {
        if (!firstInvalid) firstInvalid = row;
        return;
      }
      updates[row.prize.id] = num;
    });
    if (firstInvalid) {
      showToast('请输入 0 ~ 9999 的整数');
      firstInvalid.input.focus();
      if (firstInvalid.input.select) firstInvalid.input.select();
      return;
    }
    Object.keys(updates).forEach(function (id) {
      if (state.pool.state.stock && Object.prototype.hasOwnProperty.call(state.pool.state.stock, id)) {
        // 输入的是「界面上显示的剩余数量」；若有尚未揭晓的抽取，先把它们占用的名额从实际库存里扣掉
        const pending = state.unrevealed[id] || 0;
        state.pool.state.stock[id] = Math.max(0, updates[id] - pending);
      }
    });
    persist();
    refreshInventory(null);
    closeSettings();
    showToast('设置已保存');
  }

  function toggleSound() {
    state.soundOn = !state.soundOn;
    if (window.GameSound) window.GameSound.setEnabled(state.soundOn);
    state.slots.forEach(function (slot) {
      slot.stage.setSoundEnabled(state.soundOn);
    });
    updateSoundBtn();
    persist();
    if (state.soundOn && window.GameSound) window.GameSound.click();
  }

  function stockSummary() {
    return state.config.prizes
      .map(function (p) {
        return (p.short || p.name) + (hasStock(p) ? ' ×' + p.stock : ' 不限量');
      })
      .join(' · ');
  }

  function resetAll() {
    const ok = window.confirm('确定重置所有席位吗？\n剩余奖品将恢复为：' + stockSummary() + '，四位旅行者的祈愿次数也会清空。');
    if (!ok) return false;
    state.slots.forEach(function (slot) {
      if (!slot.stage.isIdle()) slot.stage.abort();
      slot.drawing = false;
      slot.draws = 0;
    });
    state.unrevealed = {};
    state.pool = window.GachaEngine.createEngine(state.config, null);
    refreshStats();
    refreshInventory(null);
    persist();
    showToast('已重置全部祈愿记录');
    return true;
  }

  function bindGlobalControls() {
    const soundBtn = document.getElementById('btn-sound');
    const resetBtn = document.getElementById('btn-reset');
    if (soundBtn) soundBtn.addEventListener('click', toggleSound);
    if (resetBtn) resetBtn.addEventListener('click', resetAll);

    const settingsBtn = document.getElementById('btn-settings');
    const closeBtn = document.getElementById('settings-close');
    const cancelBtn = document.getElementById('settings-cancel');
    const applyBtn = document.getElementById('settings-apply');
    const soundSwitch = document.getElementById('settings-sound');
    const settingsReset = document.getElementById('settings-reset');
    if (settingsBtn) settingsBtn.addEventListener('click', openSettings);
    if (closeBtn) closeBtn.addEventListener('click', closeSettings);
    if (cancelBtn) cancelBtn.addEventListener('click', closeSettings);
    if (applyBtn) applyBtn.addEventListener('click', applySettings);
    if (soundSwitch) soundSwitch.addEventListener('click', toggleSound);
    if (settingsReset) {
      settingsReset.addEventListener('click', function () {
        if (resetAll()) closeSettings();
      });
    }
    const modal = document.getElementById('settings-modal');
    if (modal) {
      modal.addEventListener('mousedown', function (e) {
        if (e.target === modal) closeSettings();
      });
    }
    document.addEventListener('keydown', function (e) {
      if (state.settingsOpen && e.key === 'Escape') {
        e.preventDefault();
        closeSettings();
      }
    });
  }

  function applyCopy(config) {
    document.title = (config.title || '牛客祈愿') + ' · 原神风四席抽奖';
    const titleEl = document.getElementById('brand-title');
    const subEl = document.getElementById('brand-subtitle');
    const hintEl = document.getElementById('hint-text');
    if (titleEl && config.title) titleEl.textContent = config.title;
    if (subEl && config.subtitle) subEl.textContent = config.subtitle;
    if (hintEl && config.poolNote) hintEl.textContent = config.poolNote;
  }

  function init() {
    const config = window.GACHA_CONFIG;
    if (!window.GachaEngine || !window.WishStage) {
      renderFatal(new Error('脚本加载不完整，请确认 js 目录下的文件存在'));
      return;
    }
    try {
      window.GachaEngine.validateConfig(config);
      if (!Array.isArray(config.prizes) || config.prizes.length === 0) {
        throw new Error('奖品配置错误：prizes 不能为空');
      }
    } catch (err) {
      renderFatal(err);
      return;
    }

    state.config = config;
    applyCopy(config);

    const saved = loadSaved();
    const savedSlotRecs = saved && Array.isArray(saved.slots) ? saved.slots : [];
    state.soundOn = saved && typeof saved.sound === 'boolean' ? saved.sound : true;
    if (window.GameSound) window.GameSound.setEnabled(state.soundOn);
    updateSoundBtn();

    // 四人共享的唯一奖池：不传 rng，引擎自动使用 crypto.getRandomValues 生成随机数
    state.pool = window.GachaEngine.createEngine(config, saved && saved.pool ? saved.pool : null);

    buildInventory();
    buildSettingsRows();

    const slotDefs = Array.isArray(config.slots) && config.slots.length > 0 ? config.slots : DEFAULT_SLOTS;
    const slotsEl = document.getElementById('slots');
    slotDefs.forEach(function (slotCfg, index) {
      const slot = buildSlot(slotCfg, index, savedSlotRecs);
      slotsEl.appendChild(slot.article);
      wireImageFallback(slot.els.frame);
      slot.els.wishBtn.addEventListener('click', function () { onWishClick(slot); });
      state.slots.push(slot);
    });

    refreshStats();
    refreshInventory(null);
    bindGlobalControls();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
