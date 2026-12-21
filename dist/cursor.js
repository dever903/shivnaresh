(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var isTouchOnly =
    window.matchMedia &&
    window.matchMedia('(pointer: coarse)').matches &&
    !window.matchMedia('(any-pointer: fine)').matches;
  var prefersReduced =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (isTouchOnly || prefersReduced) return;

  var IDLE_SRC = '/assets/idle.webp?v=4';
  var CLICK_SRC = '/assets/click.webp?v=4';
  var FALLBACK_SRC = '/assets/idle-fallback.png';
  var CLICK_DURATION_MS = 900;
  var REFRESH_INTERVAL_MS = 30000;
  var HOVER_SELECTOR =
    'a, button, [role="button"], input[type="submit"], input[type="button"], summary, label[for], [data-cursor]';

  var settings = { cursorSize: 96, followSpeed: 0.18, enabled: true };
  var mouseX = -9999;
  var mouseY = -9999;
  var curX = -9999;
  var curY = -9999;
  var hasMoved = false;
  var isHoveringInteractive = false;
  var hoveredEl = null;
  var clickTimer = null;
  var rafId = null;
  var lastTime = performance.now();

  // Preload both WebP animations into memory as Blobs for 0ms lag-free playback & clean restart
  var idleBlobUrl = '';
  var clickBlob = null;
  var clickObjUrl = '';

  fetch(IDLE_SRC)
    .then(function (r) { return r.ok ? r.blob() : null; })
    .then(function (b) {
      if (b) {
        idleBlobUrl = URL.createObjectURL(b);
        if (idleImg && idleImg.src.indexOf(FALLBACK_SRC) === -1) {
          idleImg.src = idleBlobUrl;
        }
      }
    })
    .catch(function () { });

  fetch(CLICK_SRC)
    .then(function (r) { return r.ok ? r.blob() : null; })
    .then(function (b) {
      if (b) clickBlob = b;
    })
    .catch(function () { });

  var styleEl = document.createElement('style');
  styleEl.id = 'bird-cursor-hide-style';
  styleEl.textContent = '*, *::before, *::after { cursor: none !important; } .custom-cursor-ring { display: none !important; }';

  var wrapper = document.createElement('div');
  wrapper.id = 'bird-cursor-root';
  wrapper.setAttribute('aria-hidden', 'true');
  wrapper.style.cssText =
    'position:fixed;top:0;left:0;pointer-events:none;z-index:2147483647;will-change:transform;display:none;transform:translate3d(-9999px,-9999px,0);';

  var idleImg = document.createElement('img');
  idleImg.alt = '';
  idleImg.draggable = false;
  idleImg.src = IDLE_SRC;
  idleImg.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain;pointer-events:none;user-select:none;';
  idleImg.onerror = function () {
    if (idleImg.src.indexOf(FALLBACK_SRC) === -1) {
      idleImg.src = FALLBACK_SRC;
    }
  };

  var clickImg = document.createElement('img');
  clickImg.alt = '';
  clickImg.draggable = false;
  clickImg.style.cssText = 'display:none;width:100%;height:100%;object-fit:contain;pointer-events:none;user-select:none;';

  wrapper.appendChild(idleImg);
  wrapper.appendChild(clickImg);

  function mount() {
    if (!document.body) return;
    if (!document.getElementById('bird-cursor-root')) {
      document.body.appendChild(wrapper);
    }
    applyEnabledState();
  }

  function applyEnabledState() {
    var head = document.head || document.documentElement;
    if (settings.enabled) {
      if (head && !document.getElementById('bird-cursor-hide-style')) {
        head.appendChild(styleEl);
      }
      wrapper.style.width = settings.cursorSize + 'px';
      wrapper.style.height = settings.cursorSize + 'px';
      wrapper.style.display = hasMoved ? 'block' : 'none';
      startLoop();
    } else {
      var existingStyle = document.getElementById('bird-cursor-hide-style');
      if (existingStyle && existingStyle.parentNode) {
        existingStyle.parentNode.removeChild(existingStyle);
      }
      wrapper.style.display = 'none';
      stopLoop();
    }
  }

  function fetchSettings() {
    fetch('/api/cursor-settings', { method: 'GET', cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('status_' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || typeof data !== 'object') return;
        var size = Number(data.cursorSize);
        var speed = Number(data.followSpeed);
        if (Number.isFinite(size)) settings.cursorSize = Math.min(256, Math.max(32, size));
        if (Number.isFinite(speed)) settings.followSpeed = Math.min(0.5, Math.max(0.05, speed));
        if (typeof data.enabled === 'boolean') settings.enabled = data.enabled;
        applyEnabledState();
      })
      .catch(function () {
        applyEnabledState();
      });
  }

  function renderFrame(now) {
    if (!settings.enabled) {
      rafId = null;
      return;
    }
    var dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    if (hasMoved) {
      var targetX = mouseX;
      var targetY = mouseY;
      if (isHoveringInteractive && hoveredEl && hoveredEl.getBoundingClientRect) {
        var rect = hoveredEl.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0 && rect.width < 360 && rect.height < 140) {
          var cx = rect.left + rect.width / 2;
          var cy = rect.top + rect.height / 2;
          targetX = mouseX + (cx - mouseX) * 0.35;
          targetY = mouseY + (cy - mouseY) * 0.35;
        }
      }
      var dx = targetX - curX;
      var dy = targetY - curY;
      // Frame-rate-independent smoothing (zero trailing lag on 60Hz/120Hz/144Hz)
      var alpha = 1 - Math.pow(1 - settings.followSpeed, dt * 60);
      if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) {
        curX = targetX;
        curY = targetY;
      } else {
        curX += dx * alpha;
        curY += dy * alpha;
      }

      var tilt = Math.max(-20, Math.min(20, dx * 0.35));
      var scale = isHoveringInteractive ? 1.25 : 1;
      var half = settings.cursorSize / 2;
      wrapper.style.transform =
        'translate3d(' +
        (curX - half).toFixed(2) +
        'px,' +
        (curY - half).toFixed(2) +
        'px,0) rotate(' +
        tilt.toFixed(2) +
        'deg) scale(' +
        scale +
        ')';
    }
    rafId = window.requestAnimationFrame(renderFrame);
  }

  function startLoop() {
    if (rafId === null) {
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(renderFrame);
    }
  }

  function stopLoop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  window.addEventListener(
    'mousemove',
    function (e) {
      mouseX = e.clientX;
      mouseY = e.clientY;
      if (!hasMoved) {
        curX = mouseX;
        curY = mouseY;
        hasMoved = true;
        if (settings.enabled) wrapper.style.display = 'block';
      }
      var target = e.target;
      hoveredEl = target && target.closest ? target.closest(HOVER_SELECTOR) : null;
      isHoveringInteractive = Boolean(hoveredEl);
    },
    { passive: true }
  );

  document.addEventListener('mouseleave', function () {
    wrapper.style.display = 'none';
  });

  document.addEventListener('mouseenter', function () {
    if (hasMoved && settings.enabled) wrapper.style.display = 'block';
  });

  window.addEventListener(
    'mousedown',
    function () {
      if (!settings.enabled) return;
      if (clickTimer) {
        window.clearTimeout(clickTimer);
        clickTimer = null;
      }
      if (clickBlob) {
        if (clickObjUrl) URL.revokeObjectURL(clickObjUrl);
        clickObjUrl = URL.createObjectURL(clickBlob);
        clickImg.src = clickObjUrl;
      } else {
        clickImg.src = CLICK_SRC + '&t=' + Date.now();
      }
      var showClickFrame = function () {
        idleImg.style.display = 'none';
        clickImg.style.display = 'block';
      };
      if (typeof clickImg.decode === 'function') {
        clickImg.decode().then(showClickFrame).catch(showClickFrame);
      } else {
        showClickFrame();
      }

      clickTimer = window.setTimeout(function () {
        clickImg.style.display = 'none';
        idleImg.style.display = 'block';
        clickTimer = null;
      }, CLICK_DURATION_MS);
    },
    { passive: true }
  );

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }

  fetchSettings();
  window.setInterval(fetchSettings, REFRESH_INTERVAL_MS);
})();
