/**
 * 音效模块：使用素材文件（来自开源项目 onespxace/genshenqiyuan）
 *   assets/audio/click.mp3   —— 点击「祈愿」时的点击音（原 dian.MP3）
 *   assets/audio/reveal.mp3  —— 揭晓奖品时的「得到」音效（原 dedao.MP3）
 * 用小型音频池支持四个席位同时播放，互不打断。
 */
window.GameSound = (function () {
  'use strict';

  const FILES = {
    click: { src: 'assets/audio/click.mp3', volume: 0.65, size: 3 },
    reveal: { src: 'assets/audio/reveal.mp3', volume: 0.85, size: 3 },
  };

  let enabled = true;
  const pools = {};

  function buildPools() {
    Object.keys(FILES).forEach(function (name) {
      const cfg = FILES[name];
      const list = [];
      for (let i = 0; i < cfg.size; i++) {
        const audio = new Audio(cfg.src);
        audio.preload = 'auto';
        audio.volume = cfg.volume;
        list.push(audio);
      }
      pools[name] = { list: list, next: 0 };
    });
  }

  function play(name) {
    if (!enabled) return;
    const pool = pools[name];
    if (!pool) return;
    const audio = pool.list[pool.next % pool.list.length];
    pool.next += 1;
    try {
      audio.currentTime = 0;
      const p = audio.play();
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {
      /* 音效失败不影响主流程 */
    }
  }

  function stopAll() {
    Object.keys(pools).forEach(function (name) {
      pools[name].list.forEach(function (audio) {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch (e) {
          /* ignore */
        }
      });
    });
  }

  try {
    buildPools();
  } catch (e) {
    /* 极老浏览器不支持 Audio 时静默降级 */
  }

  return {
    isEnabled: function () {
      return enabled;
    },
    setEnabled: function (v) {
      enabled = !!v;
      if (!enabled) stopAll();
    },
    /** 点击「祈愿」 */
    click: function () {
      play('click');
    },
    /** 演出开始（素材自带音轨，这里不叠音） */
    whoosh: function () {},
    /** 揭晓奖品 */
    reveal: function () {
      play('reveal');
    },
    /** 收下奖品 */
    accept: function () {},
  };
})();
