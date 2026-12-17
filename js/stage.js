/**
 * 单个席位的祈愿演出控制器
 * 每个席位拥有独立的舞台 DOM 与 <video>，因此四个席位可以同时播放、互不干扰。
 *
 * 演出流程（严格仿原神单抽，不提供跳过，动画完整播完）：
 *   1. video 阶段：按奖品配置的光效 fx 选择素材完整播放
 *        - 帆布袋 fx=radiance：明光素材完整播放
 *        - 吧唧/徽章 fx=gold：金光素材完整播放
 *        - 鼠标垫 fx=purple：紫光素材完整播放
 *        - 未配置 fx 时兜底：5★=金光、4★=紫光、3★=紫光素材前段蓝色流星
 *   2. reveal 阶段：白色闪光转场 → 原神式单抽结果页
 *        - 3★ / 4★：星级物品卡片居中，下方奖品名与描述
 *        - 5★：金色光芒背景 + 大图居中 + 金色五星 + 奖品名
 *        - 首次获得显示 NEW 标记；点击任意空白处（或回车/空格）收下
 */
window.WishStage = (function () {
  'use strict';

  const STAR_PATH =
    'M12 1.6l3.15 6.55 7.15.95-5.25 4.95 1.33 7.05L12 17.72l-6.38 3.38 1.33-7.05L1.7 9.1l7.15-.95L12 1.6z';
  const DEFAULT_URLS = {
    purple: 'assets/videos/wish-purple.mp4',
    gold: 'assets/videos/wish-gold.mp4',
    radiance: 'assets/videos/wish-radiance.mp4',
  };
  const DEFAULT_TIMELINE = {
    threeStarCutoff: 3.54,
    endOffset: 0.05,
  };
  const SPARK_PALETTE = {
    3: ['255,255,255', '196,226,255', '128,180,255'],
    4: ['255,255,255', '238,212,255', '192,140,255'],
    5: ['255,255,255', '255,236,186', '255,198,102'],
    radiance: ['255,214,236', '196,242,255', '255,236,170'],
  };

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function create(container, config, hooks) {
    hooks = hooks || {};

    const root = document.createElement('div');
    root.className = 'stage';
    root.hidden = true;
    root.dataset.phase = 'idle';
    root.dataset.rarity = '3';
    root.innerHTML = [
      '<video class="stage-video" playsinline preload="auto"></video>',
      '<div class="reveal">',
      '  <div class="reveal-bg"></div>',
      '  <div class="reveal-rays"></div>',
      '  <div class="reveal-rays rays-2"></div>',
      '  <div class="reveal-halo"></div>',
      '  <div class="reveal-sparks" aria-hidden="true"></div>',
      '  <div class="result">',
      '    <div class="result-showcase">',
      '      <span class="new-tag" hidden>NEW</span>',
      '      <img class="result-img" alt="" draggable="false">',
      '      <span class="result-initial" hidden></span>',
      '      <div class="result-stars" aria-hidden="true"></div>',
      '    </div>',
      '    <h2 class="result-name"></h2>',
      '    <p class="result-desc"></p>',
      '  </div>',
      '  <div class="result-hint">',
      '    <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="3" width="11" height="18" rx="5.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M12 7v3.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
      '    <span>点击空白处收下</span>',
      '  </div>',
      '</div>',
      '<div class="stage-flash" aria-hidden="true"></div>',
    ].join('');
    container.appendChild(root);

    const el = {
      video: root.querySelector('.stage-video'),
      reveal: root.querySelector('.reveal'),
      flash: root.querySelector('.stage-flash'),
      sparks: root.querySelector('.reveal-sparks'),
      showcase: root.querySelector('.result-showcase'),
      img: root.querySelector('.result-img'),
      initial: root.querySelector('.result-initial'),
      newTag: root.querySelector('.new-tag'),
      stars: root.querySelector('.result-stars'),
      name: root.querySelector('.result-name'),
      desc: root.querySelector('.result-desc'),
    };

    const videosCfg = config.videos || {};
    const urls = {
      purple: videosCfg.purple || DEFAULT_URLS.purple,
      gold: videosCfg.gold || DEFAULT_URLS.gold,
      radiance: videosCfg.radiance || DEFAULT_URLS.radiance,
    };
    const timeline = Object.assign({}, DEFAULT_TIMELINE, videosCfg.timeline || {});
    const endOffset = Number(timeline.endOffset) >= 0 ? Number(timeline.endOffset) : DEFAULT_TIMELINE.endOffset;
    const threeStarCutoff = Number(timeline.threeStarCutoff) || DEFAULT_TIMELINE.threeStarCutoff;

    let phase = 'idle'; // idle | video | reveal | leaving
    let soundOn = window.GameSound ? window.GameSound.isEnabled() : true; // 演出视频自带声音，受全局音效开关控制
    let current = null;
    let pollTimer = 0;
    let revealTimer = 0;
    let leaveTimer = 0;
    let videoDone = false;
    let acceptReadyAt = 0;

    function clearTimers() {
      clearInterval(pollTimer);
      pollTimer = 0;
      clearTimeout(revealTimer);
      revealTimer = 0;
      clearTimeout(leaveTimer);
      leaveTimer = 0;
    }

    function onVideoEnded() {
      finishVideo();
    }
    function onVideoError() {
      finishVideo();
    }
    function detachVideo() {
      el.video.removeEventListener('ended', onVideoEnded);
      el.video.removeEventListener('error', onVideoError);
    }
    function attachVideo() {
      el.video.addEventListener('ended', onVideoEnded);
      el.video.addEventListener('error', onVideoError);
    }

    el.img.addEventListener('load', function () {
      el.img.hidden = false;
      el.initial.hidden = true;
    });
    el.img.addEventListener('error', function () {
      el.img.hidden = true;
      el.initial.hidden = false;
    });

    /** 演出素材由奖品自身的 fx 决定：radiance=明光 / gold=金光 / purple=紫光；未配置时按稀有度兜底 */
    function pickVariant(result) {
      const prize = result.prize || {};
      const rarity = result.rarity || prize.rarity || 3;
      const fx = prize.fx;
      if (fx === 'radiance') return { src: urls.radiance, cutoff: 0 };
      if (fx === 'gold') return { src: urls.gold, cutoff: 0 };
      if (fx === 'purple') return { src: urls.purple, cutoff: 0 };
      if (rarity >= 5) return { src: urls.gold, cutoff: 0 };
      if (rarity === 4) return { src: urls.purple, cutoff: 0 };
      return { src: urls.purple, cutoff: threeStarCutoff };
    }

    function fillReveal(result) {
      const prize = result.prize;
      const rarity = result.rarity || prize.rarity || 3;

      el.newTag.hidden = !result.isNew;

      let starsHtml = '';
      for (let i = 0; i < rarity; i++) {
        starsHtml +=
          '<span class="rstar" style="--i:' +
          i +
          '"><svg viewBox="0 0 24 24"><path d="' +
          STAR_PATH +
          '"/></svg></span>';
      }
      el.stars.innerHTML = starsHtml;

      el.name.textContent = prize.name || '';
      el.desc.textContent = prize.desc || '';

      el.initial.textContent = (prize.name || '?').trim().charAt(0) || '?';
      if (prize.image) {
        el.img.hidden = false;
        el.initial.hidden = true;
        el.img.alt = prize.name || '';
        el.img.src = prize.image;
      } else {
        el.img.removeAttribute('src');
        el.img.hidden = true;
        el.initial.hidden = false;
      }
    }

    function buildSparks(rarity, radiance) {
      const count = rarity >= 5 ? (radiance ? 40 : 30) : rarity === 4 ? 18 : 10;
      const palette = radiance && rarity >= 5 ? SPARK_PALETTE.radiance : SPARK_PALETTE[rarity] || SPARK_PALETTE[3];
      let html = '';
      for (let i = 0; i < count; i++) {
        const x = rand(1, 99).toFixed(2);
        const y = rand(3, 97).toFixed(2);
        const glint = i % 4 === 0;
        const size = glint ? rand(8, rarity >= 5 ? 17 : 12).toFixed(1) : rand(2.2, 5).toFixed(1);
        const dur = rand(2.2, 4.8).toFixed(2);
        const delay = rand(0, 2.2).toFixed(2);
        const color = palette[i % palette.length];
        html +=
          '<i class="spark ' +
          (glint ? 'spark--glint' : 'spark--dot') +
          '" style="--x:' +
          x +
          '%;--y:' +
          y +
          '%;--s:' +
          size +
          'px;--dur:' +
          dur +
          's;--delay:' +
          delay +
          's;--c:rgba(' +
          color +
          ')"></i>';
      }
      el.sparks.innerHTML = html;
    }

    function enterReveal() {
      if (phase !== 'video') return;
      phase = 'reveal';
      root.dataset.phase = 'reveal';

      el.flash.classList.remove('is-flash');
      void el.flash.offsetWidth;
      el.flash.classList.add('is-flash');

      revealTimer = setTimeout(function () {
        revealTimer = 0;
        if (phase !== 'reveal') return;
        buildSparks(current.rarity, current.radiance);
        acceptReadyAt = performance.now() + 520;
        el.reveal.classList.add('is-show');
        if (hooks.onReveal) hooks.onReveal(current);
      }, 130);

      if (window.GameSound) window.GameSound.reveal(current.rarity, current.radiance);
    }

    function finishVideo() {
      if (phase !== 'video' || videoDone) return;
      videoDone = true;
      clearInterval(pollTimer);
      pollTimer = 0;
      detachVideo();
      try {
        el.video.pause();
      } catch (e) {
        /* ignore */
      }
      enterReveal();
    }

    function play(result) {
      if (phase !== 'idle') return false;
      current = result;
      const rarity = result.rarity || result.prize.rarity || 3;

      root.dataset.rarity = String(rarity);
      root.classList.toggle('is-radiance', !!result.radiance);
      root.classList.remove('is-leaving');
      root.hidden = false;
      root.dataset.phase = 'video';
      el.reveal.classList.remove('is-show');
      el.flash.classList.remove('is-flash');
      el.sparks.innerHTML = '';
      fillReveal(result);

      const variant = pickVariant(result);
      videoDone = false;
      acceptReadyAt = 0;
      phase = 'video';

      const video = el.video;
      detachVideo();
      attachVideo();
      try {
        video.pause();
      } catch (e) {
        /* ignore */
      }
      video.muted = !soundOn; // 播放素材自带的原声（音效关闭时静音）
      video.volume = 1;
      video.playsInline = true;
      video.preload = 'auto';
      if (video.dataset.src !== variant.src) {
        video.dataset.src = variant.src;
        video.src = variant.src;
        try {
          video.load();
        } catch (e) {
          /* ignore */
        }
      }
      try {
        video.currentTime = 0;
      } catch (e) {
        /* ignore */
      }

      function fallbackIfPaused() {
        if (phase === 'video') {
          setTimeout(function () {
            if (phase === 'video' && video.paused) finishVideo();
          }, 420);
        }
      }
      const playPromise = video.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(function () {
          if (phase !== 'video') return;
          if (!video.muted) {
            // 浏览器拦截带声音的播放时，静音重试，保证动画仍然完整播完
            video.muted = true;
            const retry = video.play();
            if (retry && typeof retry.catch === 'function') retry.catch(fallbackIfPaused);
          } else {
            fallbackIfPaused();
          }
        });
      }

      // 轮询进度：3★ 在白色闪光帧截断；其余视频播放到自然结尾前 endOffset 秒收尾。
      // 同时兜底“素材加载失败 / 长时间卡住”的情况，正常播放时不会提前结束。
      let lastT = -1;
      let lastMove = performance.now();
      pollTimer = setInterval(function () {
        if (phase !== 'video') return;
        const t = video.currentTime;
        if (video.ended) {
          finishVideo();
          return;
        }
        if (variant.cutoff > 0 && t >= variant.cutoff) {
          finishVideo();
          return;
        }
        if (variant.cutoff <= 0 && isFinite(video.duration) && video.duration > 0 && t >= video.duration - endOffset) {
          finishVideo();
          return;
        }
        if (t !== lastT) {
          lastT = t;
          lastMove = performance.now();
        } else if (performance.now() - lastMove > (t < 0.15 ? 3200 : 5000)) {
          finishVideo();
        }
      }, 24);

      if (window.GameSound) window.GameSound.whoosh(rarity, !!result.radiance);
      return true;
    }

    function accept() {
      if (phase !== 'reveal') return;
      phase = 'leaving';
      root.dataset.phase = 'leaving';
      if (window.GameSound) window.GameSound.accept();
      if (hooks.onAccept) hooks.onAccept(current);
      el.reveal.classList.remove('is-show');
      root.classList.add('is-leaving');
      leaveTimer = setTimeout(function () {
        leaveTimer = 0;
        close();
      }, 320);
    }

    function resetDom() {
      clearTimers();
      detachVideo();
      try {
        el.video.pause();
      } catch (e) {
        /* ignore */
      }
      el.reveal.classList.remove('is-show');
      el.flash.classList.remove('is-flash');
      el.sparks.innerHTML = '';
      root.hidden = true;
      root.dataset.phase = 'idle';
      root.classList.remove('is-leaving', 'is-radiance');
    }

    function close() {
      const finished = current;
      resetDom();
      phase = 'idle';
      current = null;
      if (hooks.onClosed) hooks.onClosed(finished);
    }

    function abort() {
      resetDom();
      phase = 'idle';
      current = null;
    }

    root.addEventListener('click', function () {
      if (phase === 'reveal' && performance.now() >= acceptReadyAt) accept();
    });

    window.addEventListener('keydown', function (e) {
      if (phase !== 'reveal' || performance.now() < acceptReadyAt) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        accept();
      }
    });

    /** 全局音效开关切换时，同步静音/恢复正在播放的演出视频 */
    function setSoundEnabled(enabled) {
      soundOn = !!enabled;
      if (phase === 'video' && el.video) el.video.muted = !soundOn;
    }

    return {
      root: root,
      play: play,
      accept: accept,
      abort: abort,
      setSoundEnabled: setSoundEnabled,
      isIdle: function () {
        return phase === 'idle';
      },
      getPhase: function () {
        return phase;
      },
    };
  }

  return { create: create };
})();
