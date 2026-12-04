/**
 * 商業版互動式網頁漫畫閱讀器引擎 (v2-commercial 階段二)
 * - SPA 無縫翻頁（不整頁重整、支援瀏覽器上一頁／下一頁）
 * - 跨頁 BGM 無縫延續與淡入淡出（整合 ComicAudioManager）
 * - 下一頁 JSON 與主圖自動背景預載入
 * - 全頁／寬度雙模式、自由縮放、沉浸式工具列、本頁重播
 * - 桌機／手機獨立互動提示預設 + 首次進入導覽氣泡
 */
(function () {
  const ROUTE_A = [
    'cover',
    'pg01', 'pg02', 'pg03', 'pg04', 'pg05',
    'pg06', 'pg07', 'pg08', 'pg09', 'pg10',
    'pg11', 'pg12', 'pg13', 'pg14', 'pg15',
    'pg16', 'pg17', 'pg18', 'pg19'
  ];
  const ROUTE_B = ['pg10B', 'pg11B', 'pg12B', 'pg13B', 'pg14B', 'pg15B', 'pg16B'];

  const MIN_ZOOM = 0.75;
  const MAX_ZOOM = 2.5;
  const ZOOM_STEP = 0.25;

  const audio = new window.ComicAudioManager();
  const configCache = new Map();
  const preloadedImages = new Set();

  // === 狀態 ===
  let currentPageId = new URLSearchParams(location.search).get('page') || 'cover';
  let currentStep = 1;
  let pageData = null;
  let loadToken = 0; // 避免快速連點翻頁時舊請求覆蓋新頁面
  let autoTimer = null;
  let activeIntervals = [];
  let toastTimer = null;
  let pingTimer = null;
  let onboardTimer = null;
  let immersiveMode = false;

  // 裝置偵測（實機觸控 + 窄螢幕即時響應）
  const mobileQuery = window.matchMedia('(hover: none), (pointer: coarse), (max-width: 820px)');
  let isMobileMode = mobileQuery.matches;

  let viewMode = 'fit-screen';
  let zoomLevel = 1;
  let hintsEnabled = false;

  function getDeviceKey(base) {
    return `${base}_${isMobileMode ? 'mobile' : 'desktop'}`;
  }

  function loadDevicePreferences() {
    const savedMode = localStorage.getItem(getDeviceKey('comic_v2_view_mode'));
    viewMode = savedMode || (isMobileMode ? 'fit-width' : 'fit-screen');

    const savedHints = localStorage.getItem(getDeviceKey('comic_v2_hints'));
    // 手機預設開啟閃亮＋微縮放引導；桌機預設關閉（維持滑鼠 Hover 探索）
    hintsEnabled = savedHints !== null ? savedHints === 'true' : isMobileMode;
  }

  // === 閱讀進度與結局記錄（同時為階段三首頁與圖鑑鋪路） ===
  function recordProgress(pageId) {
    try {
      localStorage.setItem('comic_v2_last_page', pageId);
      const visited = new Set(JSON.parse(localStorage.getItem('comic_v2_visited') || '[]'));
      visited.add(pageId);
      localStorage.setItem('comic_v2_visited', JSON.stringify([...visited]));

      if (pageId === 'pg19' || pageId === 'pg16B') {
        const endings = new Set(JSON.parse(localStorage.getItem('comic_v2_endings') || '[]'));
        endings.add(pageId === 'pg19' ? 'ending_A' : 'ending_B');
        localStorage.setItem('comic_v2_endings', JSON.stringify([...endings]));
      }
    } catch (_) {}
  }

  // === UI 輔助 ===
  function showToast(msg) {
    const el = document.getElementById('readerToast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }

  function setLoading(isLoading, message = '頁面載入中…', isError = false) {
    const loadingEl = document.getElementById('loading');
    const tipEl = document.getElementById('loadingTip');
    tipEl.textContent = message;
    loadingEl.classList.toggle('has-error', isError);
    document.body.classList.toggle('loading', isLoading);
  }

  // === 首次進入「提示開關」引導氣泡（無論從目錄哪一頁進入皆會顯示） ===
  function showOnboardingGuideIfNeeded() {
    const seenKey = getDeviceKey('comic_v2_onboard_dismissed');
    if (sessionStorage.getItem(seenKey) === '1') return;

    const banner = document.getElementById('onboardBanner');
    const titleEl = document.getElementById('onboardTitle');
    const descEl = document.getElementById('onboardDesc');

    if (isMobileMode) {
      titleEl.textContent = '手機閱讀互動提示';
      descEl.textContent = '目前已預設開啟「發光互動框」引導點擊；隨時可點上方「💡」自由開關（關閉後點空白處也能閃現提示）。';
    } else {
      titleEl.textContent = '探索互動模式';
      descEl.textContent = '移動滑鼠探索可互動的漫畫格！若想直接顯示互動位置，隨時可點上方「💡 提示」（或按 H 鍵）自由開關。';
    }

    banner.classList.add('show');

    clearTimeout(onboardTimer);
    onboardTimer = setTimeout(() => hideOnboardingGuide(true), 12000);
  }

  function hideOnboardingGuide(markSeen = true) {
    clearTimeout(onboardTimer);
    document.getElementById('onboardBanner').classList.remove('show');
    if (markSeen) {
      sessionStorage.setItem(getDeviceKey('comic_v2_onboard_dismissed'), '1');
    }
  }

  // === 觀看模式 & 縮放 ===
  function applyViewSettings() {
    document.body.classList.toggle('view-fit-screen', viewMode === 'fit-screen');
    document.body.classList.toggle('view-fit-width', viewMode === 'fit-width');
    document.body.classList.toggle('is-zoomed', zoomLevel > 1.01);
    document.documentElement.style.setProperty('--zoom', String(zoomLevel));

    const btnViewMode = document.getElementById('btnViewMode');
    btnViewMode.textContent = viewMode === 'fit-screen' ? '全頁' : '寬度';
    btnViewMode.classList.toggle('is-active', viewMode === 'fit-width');

    document.getElementById('zoomLabel').textContent = `${Math.round(zoomLevel * 100)}%`;
    document.getElementById('btnZoomOut').classList.toggle('is-disabled', zoomLevel <= MIN_ZOOM);
    document.getElementById('btnZoomIn').classList.toggle('is-disabled', zoomLevel >= MAX_ZOOM);
  }

  function setViewMode(mode, notify = true) {
    viewMode = mode;
    zoomLevel = 1;
    localStorage.setItem(getDeviceKey('comic_v2_view_mode'), viewMode);
    applyViewSettings();
    if (notify) {
      showToast(viewMode === 'fit-screen' ? '已切換：全頁適應螢幕' : '已切換：寬度閱讀模式（適合看清文字）');
    }
  }

  function setZoom(nextZoom) {
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(nextZoom * 100) / 100));
    if (clamped === zoomLevel) return;
    zoomLevel = clamped;
    applyViewSettings();
  }

  // === 互動提示 ===
  function applyHintsState() {
    document.body.classList.toggle('hints-on', hintsEnabled);
    const btnHints = document.getElementById('btnHints');
    btnHints.classList.toggle('is-active', hintsEnabled);
    btnHints.setAttribute('aria-pressed', String(hintsEnabled));
    btnHints.title = '開關互動閃亮提示 (H)';
  }

  function toggleHints() {
    hintsEnabled = !hintsEnabled;
    localStorage.setItem(getDeviceKey('comic_v2_hints'), String(hintsEnabled));
    applyHintsState();
    showToast(hintsEnabled ? '互動提示：已開啟' : '互動提示：已關閉');
  }

  function triggerHintPing() {
    if (hintsEnabled) return;
    const hasInteractive = document.querySelector('#hotspotLayer .hs.interactive:not(.hs-transparent)');
    if (!hasInteractive) return;

    document.body.classList.remove('hints-ping');
    void document.body.offsetWidth;
    document.body.classList.add('hints-ping');
    clearTimeout(pingTimer);
    pingTimer = setTimeout(() => document.body.classList.remove('hints-ping'), 1250);
  }

  // === 音效 UI 同步 ===
  function syncAudioUI() {
    const btnMute = document.getElementById('btnMute');
    const slider = document.getElementById('volumeSlider');
    const isMuted = audio.muted || audio.volume === 0;
    btnMute.textContent = isMuted ? '🔇' : (audio.volume < 0.4 ? '🔉' : '🔊');
    btnMute.classList.toggle('is-active', !isMuted);
    btnMute.title = isMuted ? '取消靜音 (M)' : '靜音 (M)';
    slider.value = String(Math.round((audio.muted ? 0 : audio.volume) * 100));
  }

  // === 沉浸式工具列收合 ===
  function setImmersive(enabled, notify = true) {
    immersiveMode = Boolean(enabled);
    document.body.classList.toggle('is-immersive', immersiveMode);
    const btn = document.getElementById('btnImmersive');
    btn.classList.toggle('is-active', immersiveMode);
    if (notify) {
      showToast(immersiveMode ? '沉浸模式：點右上角浮動鈕或按 F 恢復工具列' : '已顯示工具列');
    }
  }

  // === 資源載入與預載入 ===
  function preloadImageUrl(url) {
    if (!url || preloadedImages.has(url)) return;
    preloadedImages.add(url);
    const pre = new Image();
    pre.decoding = 'async';
    pre.src = url;
  }

  function loadPageImage(src, retryCount = 1) {
    return new Promise((resolve, reject) => {
      const img = document.getElementById('pageImg');
      img.classList.remove('ready');

      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        img.classList.add('ready');
        resolve(img);
      };

      const fail = () => {
        if (settled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        if (retryCount > 0) {
          const bust = src + (src.includes('?') ? '&' : '?') + 'r=' + Date.now();
          setTimeout(() => loadPageImage(bust, retryCount - 1).then(resolve, reject), 350);
        } else {
          reject(new Error(`無法載入圖片：${src}`));
        }
      };

      img.onload = finish;
      img.onerror = fail;
      img.src = src;

      if (img.complete && img.naturalWidth > 0) {
        finish();
      }
    });
  }

  async function fetchPageConfig(pageId) {
    if (configCache.has(pageId)) {
      return configCache.get(pageId);
    }
    const jsonPath = `assets/config/${pageId}.json`;
    const res = await fetch(jsonPath);
    if (!res.ok) {
      throw new Error(`找不到設定檔 ${jsonPath} (HTTP ${res.status})`);
    }
    const data = await res.json();
    configCache.set(pageId, data);
    return data;
  }

  function preloadStepAssets(data) {
    (data.steps || []).forEach(step => {
      (step.actions || []).forEach(action => {
        if (action.src && (action.type === 'image_overlay' || action.type === 'image_swap')) {
          preloadImageUrl(action.src);
        }
        if (action.type === 'animation' && Array.isArray(action.frames)) {
          action.frames.forEach(preloadImageUrl);
        }
      });
    });
  }

  function getAdjacentPages(pageId) {
    const order = ROUTE_B.includes(pageId) ? ROUTE_B : ROUTE_A;
    const idx = order.indexOf(pageId);
    const prev = idx > 0 ? order[idx - 1] : (pageId === 'pg10B' ? 'pg10' : null);
    const next = (idx >= 0 && idx < order.length - 1) ? order[idx + 1] : null;
    return { prev, next, order, idx };
  }

  // 背景預載入下一頁（及分支目標頁）的 JSON 與主圖，翻頁零等待
  function preloadNextPages(pageId, data) {
    const targets = new Set();
    const { next } = getAdjacentPages(pageId);
    if (next) targets.add(next);

    (data.steps || []).forEach(step => {
      (step.hotspots || []).forEach(hs => {
        if (typeof hs.nextStep === 'string' && hs.nextStep.startsWith('goto:')) {
          targets.add(hs.nextStep.split(':')[1]);
        }
      });
    });

    targets.forEach(targetId => {
      fetchPageConfig(targetId).then(nextData => {
        if (nextData && nextData.page && nextData.page.image) {
          preloadImageUrl(nextData.page.image);
        }
      }).catch(() => {});
    });
  }

  // === 清除本頁計時器與圖層 ===
  function clearStepRuntime() {
    clearTimeout(autoTimer);
    autoTimer = null;
    activeIntervals.forEach(id => clearInterval(id));
    activeIntervals = [];
    document.getElementById('hotspotLayer').innerHTML = '';
    document.getElementById('fxLayer').innerHTML = '';
  }

  // === SPA 核心：無縫載入指定頁面 ===
  async function loadPage(pageId, { pushHistory = true } = {}) {
    const myToken = ++loadToken;
    currentPageId = pageId;

    // 切頁過場淡出
    clearStepRuntime();
    audio.stopAllSfx();
    document.body.classList.add('fx-hidden');

    if (pushHistory) {
      const nextUrl = `reader.html?page=${encodeURIComponent(pageId)}`;
      if (location.search !== `?page=${encodeURIComponent(pageId)}`) {
        history.pushState({ pageId }, '', nextUrl);
      }
    }

    // 若尚未快取過此頁，顯示輕量 Loading
    const isCached = configCache.has(pageId);
    if (!isCached) {
      setLoading(true, '頁面載入中…', false);
    }

    try {
      const data = await fetchPageConfig(pageId);
      if (myToken !== loadToken) return;

      pageData = data;
      setupNavigation(pageId);
      recordProgress(pageId);

      // 標題與畫布比例
      const title = pageData.page.title || pageId;
      document.title = `${title} · 互動式網頁漫畫`;
      document.getElementById('pageTitle').textContent = title;

      const w = pageData.page.width || 1241;
      const h = pageData.page.height || 1754;
      document.documentElement.style.setProperty('--page-ratio', String(w / h));
      document.getElementById('svg').setAttribute('viewBox', `0 0 ${w} ${h}`);

      // 重置捲動位置到頂部
      const wrap = document.getElementById('readerWrap');
      wrap.scrollTop = 0;
      window.scrollTo({ top: 0, behavior: 'instant' });

      // 載入主圖（杜絕黑屏）
      await loadPageImage(pageData.page.image);
      if (myToken !== loadToken) return;

      setLoading(false);
      document.body.classList.remove('fx-hidden');

      // 跨頁 BGM 無縫處理（同一首不中斷、不同首淡出淡入）
      if (pageData.page.bgm) {
        audio.playBgm(pageData.page.bgm);
      }

      // 預載入本頁互動素材與下一頁資源
      preloadStepAssets(pageData);
      preloadNextPages(pageId, pageData);

      // 渲染第一步
      renderStep(1);
      showOnboardingGuideIfNeeded();
    } catch (err) {
      if (myToken !== loadToken) return;
      console.error(err);
      setLoading(true, `載入失敗：${err.message}`, true);
    }
  }

  // === 核心：渲染步驟 ===
  function renderStep(stepId) {
    currentStep = stepId;
    clearStepRuntime();

    const stepData = (pageData && pageData.steps || []).find(s => s.stepId === stepId);
    if (!stepData) return;

    if (stepData.actions) {
      stepData.actions.forEach(action => executeAction(action));
    }

    if (stepData.type === 'auto') {
      const duration = stepData.duration || 1000;
      autoTimer = setTimeout(() => {
        renderStep(stepData.nextStep);
      }, duration);
    } else if (stepData.type === 'interaction') {
      if (stepData.hotspots) {
        stepData.hotspots.forEach(hs => {
          createHotspot(hs, hs.nextStep || stepData.nextStep);
        });
      }
    }
  }

  function createHotspot(hsData, nextStepId) {
    const layer = document.getElementById('hotspotLayer');
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', hsData.transparent ? 'hs interactive hs-transparent' : 'hs interactive');

    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('x', hsData.x);
    rect.setAttribute('y', hsData.y);
    rect.setAttribute('width', hsData.width);
    rect.setAttribute('height', hsData.height);

    g.addEventListener('click', (e) => {
      e.stopPropagation();
      hideOnboardingGuide();
      if (typeof nextStepId === 'string' && nextStepId.startsWith('goto:')) {
        const targetPage = nextStepId.split(':')[1];
        loadPage(targetPage, { pushHistory: true });
      } else {
        renderStep(nextStepId);
      }
    });

    g.appendChild(rect);
    layer.appendChild(g);
  }

  function setSvgImageHref(imgEl, src) {
    imgEl.setAttribute('href', src);
    imgEl.setAttributeNS('http://www.w3.org/1999/xlink', 'href', src);
  }

  function executeAction(action) {
    if (action.type === 'image_swap') {
      const img = document.getElementById('pageImg');
      loadPageImage(action.src).then(() => {
        img.className = 'ready';
        if (action.cssClass) {
          void img.offsetWidth;
          img.classList.add(action.cssClass);
        }
      }).catch(err => console.error(err));
    } else if (action.type === 'sfx') {
      audio.playSfx(action.src);
    } else if (action.type === 'image_overlay') {
      createOverlayImage(action.src, action);
    } else if (action.type === 'animation') {
      if (!action.frames || action.frames.length === 0) return;
      const img = createOverlayImage(action.frames[0], action);
      let frameIndex = 0;

      const intervalId = setInterval(() => {
        let nextIndex = frameIndex + 1;
        if (nextIndex >= action.frames.length) {
          if (action.loop === false) {
            clearInterval(intervalId);
            return;
          }
          nextIndex = 0;
        }
        frameIndex = nextIndex;
        setSvgImageHref(img, action.frames[frameIndex]);
      }, action.interval || 100);

      activeIntervals.push(intervalId);
    } else if (action.type === 'change_bgm') {
      audio.playBgm(action.src, { fadeMs: 400 });
    } else if (action.type === 'fade_out_bgm') {
      audio.fadeOutBgm(action.duration || 1000);
    }
  }

  function createOverlayImage(src, config) {
    const fxLayer = document.getElementById('fxLayer');
    const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    setSvgImageHref(img, src);
    img.setAttribute('x', config.x);
    img.setAttribute('y', config.y);
    if (config.width) img.setAttribute('width', config.width);
    if (config.height) img.setAttribute('height', config.height);
    if (config.cssClass) img.setAttribute('class', config.cssClass);
    fxLayer.appendChild(img);
    return img;
  }

  // === 導覽按鈕（改為 SPA 無縫翻頁，同時保留 href 支援右鍵開新分頁） ===
  function setupNavigation(pageId) {
    const { prev, next, order, idx } = getAdjacentPages(pageId);
    const btnPrev = document.getElementById('btnPrev');
    const btnNext = document.getElementById('btnNext');
    const sidePrev = document.getElementById('sidePrev');
    const sideNext = document.getElementById('sideNext');
    const progressEl = document.getElementById('pageProgress');

    if (progressEl && idx >= 0) {
      const routeLabel = ROUTE_B.includes(pageId) ? 'B路線' : '';
      progressEl.textContent = routeLabel
        ? `${routeLabel} ${idx + 1}/${order.length}`
        : `${idx + 1}/${order.length}`;
    }

    if (prev) {
      const prevUrl = `reader.html?page=${prev}`;
      btnPrev.href = prevUrl;
      btnPrev.dataset.targetPage = prev;
      btnPrev.classList.remove('is-disabled');
      sidePrev.href = prevUrl;
      sidePrev.dataset.targetPage = prev;
      sidePrev.classList.remove('is-hidden');
    } else {
      btnPrev.removeAttribute('href');
      delete btnPrev.dataset.targetPage;
      btnPrev.classList.add('is-disabled');
      sidePrev.removeAttribute('href');
      delete sidePrev.dataset.targetPage;
      sidePrev.classList.add('is-hidden');
    }

    if (next) {
      const nextUrl = `reader.html?page=${next}`;
      btnNext.href = nextUrl;
      btnNext.dataset.targetPage = next;
      btnNext.classList.remove('is-disabled');
      sideNext.href = nextUrl;
      sideNext.dataset.targetPage = next;
      sideNext.classList.remove('is-hidden');
    } else {
      btnNext.removeAttribute('href');
      delete btnNext.dataset.targetPage;
      btnNext.classList.add('is-disabled');
      sideNext.removeAttribute('href');
      delete sideNext.dataset.targetPage;
      sideNext.classList.add('is-hidden');
    }
  }

  function handleNavClick(e) {
    // 允許 Ctrl/Cmd/中鍵開新分頁
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return;
    const target = e.currentTarget.dataset.targetPage;
    if (!target) return;
    e.preventDefault();
    loadPage(target, { pushHistory: true });
  }

  // === 綁定所有控制項 ===
  function bindControls() {
    document.getElementById('btnPrev').addEventListener('click', handleNavClick);
    document.getElementById('btnNext').addEventListener('click', handleNavClick);
    document.getElementById('sidePrev').addEventListener('click', handleNavClick);
    document.getElementById('sideNext').addEventListener('click', handleNavClick);

    document.getElementById('btnViewMode').addEventListener('click', () => {
      setViewMode(viewMode === 'fit-screen' ? 'fit-width' : 'fit-screen');
    });

    document.getElementById('btnZoomIn').addEventListener('click', () => setZoom(zoomLevel + ZOOM_STEP));
    document.getElementById('btnZoomOut').addEventListener('click', () => setZoom(zoomLevel - ZOOM_STEP));

    document.getElementById('btnHints').addEventListener('click', () => {
      hideOnboardingGuide();
      toggleHints();
    });
    document.getElementById('btnOnboardClose').addEventListener('click', hideOnboardingGuide);

    // 重播本頁互動
    document.getElementById('btnReplay').addEventListener('click', () => {
      if (!pageData) return;
      audio.stopAllSfx();
      loadPageImage(pageData.page.image).then(() => {
        const img = document.getElementById('pageImg');
        img.className = 'ready';
        renderStep(1);
        showToast('已重播本頁互動');
      }).catch(() => {});
    });

    // 音效靜音與音量滑桿
    document.getElementById('btnMute').addEventListener('click', () => {
      const muted = audio.toggleMute();
      syncAudioUI();
      showToast(muted ? '音效與背景音樂：已靜音' : '音效與背景音樂：已開啟');
    });

    document.getElementById('volumeSlider').addEventListener('input', (e) => {
      audio.setVolume(Number(e.target.value) / 100);
      syncAudioUI();
    });

    // 沉浸模式切換
    document.getElementById('btnImmersive').addEventListener('click', () => setImmersive(!immersiveMode));
    document.getElementById('btnExitImmersive').addEventListener('click', () => setImmersive(false, false));

    document.getElementById('btnRetry').addEventListener('click', () => loadPage(currentPageId, { pushHistory: false }));

    // 手機點空白處閃現提示
    const pageEl = document.getElementById('page');
    pageEl.addEventListener('click', (e) => {
      if (isMobileMode && !e.target.closest('.hs.interactive')) {
        triggerHintPing();
      }
    });

    // 雙擊空白處快速切換 100% / 150%
    pageEl.addEventListener('dblclick', (e) => {
      if (e.target.closest('.hs.interactive')) return;
      setZoom(zoomLevel > 1.05 ? 1 : 1.5);
    });

    // 桌機 Ctrl + 滾輪縮放
    window.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom(zoomLevel + (e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
    }, { passive: false });

    // 瀏覽器上一頁／下一頁同步 SPA 狀態
    window.addEventListener('popstate', () => {
      const target = new URLSearchParams(location.search).get('page') || 'cover';
      loadPage(target, { pushHistory: false });
    });

    // 切換桌機／手機視窗即時同步預設與引導
    mobileQuery.addEventListener('change', (e) => {
      isMobileMode = e.matches;
      zoomLevel = 1;
      loadDevicePreferences();
      applyViewSettings();
      applyHintsState();
      showOnboardingGuideIfNeeded();
    });

    // 鍵盤快捷鍵
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      if (e.key === 'ArrowLeft') {
        const target = document.getElementById('btnPrev').dataset.targetPage;
        if (target) loadPage(target, { pushHistory: true });
      } else if (e.key === 'ArrowRight') {
        const target = document.getElementById('btnNext').dataset.targetPage;
        if (target) loadPage(target, { pushHistory: true });
      } else if (e.key === '+' || e.key === '=') {
        setZoom(zoomLevel + ZOOM_STEP);
      } else if (e.key === '-') {
        setZoom(zoomLevel - ZOOM_STEP);
      } else if (e.key === '0') {
        setZoom(1);
      } else if (e.key.toLowerCase() === 'h') {
        hideOnboardingGuide();
        toggleHints();
      } else if (e.key.toLowerCase() === 'm') {
        const muted = audio.toggleMute();
        syncAudioUI();
        showToast(muted ? '音效與背景音樂：已靜音' : '音效與背景音樂：已開啟');
      } else if (e.key.toLowerCase() === 'f') {
        setImmersive(!immersiveMode);
      } else if (e.key === 'Escape' && immersiveMode) {
        setImmersive(false, false);
      }
    });
  }

  // === 啟動 ===
  loadDevicePreferences();
  applyViewSettings();
  applyHintsState();
  syncAudioUI();
  bindControls();
  showOnboardingGuideIfNeeded();
  history.replaceState({ pageId: currentPageId }, '', `reader.html?page=${encodeURIComponent(currentPageId)}`);
  loadPage(currentPageId, { pushHistory: false });
})();
