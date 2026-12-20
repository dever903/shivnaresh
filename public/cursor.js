(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  var isTouchOnly =
    window.matchMedia &&
    window.matchMedia('(pointer: coarse)').matches &&
    !window.matchMedia('(any-pointer: fine)').matches;
  var prefersReduced =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (isTouchOnly || prefersReduced) return;

  var IDLE_SRC = '/assets/idle.webp';
  var CLICK_SRC = '/assets/click.webp';
  var FALLBACK_SRC = '/assets/idle-fallback.png';
  var CLICK_DURATION_MS = 3000;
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
  var clickTimer = null;
  var isClicking = false;
  var rafId = null;

  // Preload click & fallback assets
  [CLICK_SRC, FALLBACK_SRC].forEach(function (src) {
    var preload = new Image();
    preload.src = src;
  });

  var styleEl = document.createElement('style');
  styleEl.id = 'bird-cursor-hide-style';
  styleEl.textContent = '*, *::before, *::after { cursor: none !important; } .custom-cursor-ring { display: none !important; }';

  var wrapper = document.createElement('div');
  wrapper.id = 'bird-cursor-root';
  wrapper.setAttribute('aria-hidden', 'true');
  wrapper.style.cssText =
    'position:fixed;top:0;left:0;pointer-events:none;z-index:2147483647;will-change:transform;opacity:0;transition:opacity 120ms ease;transform:translate3d(-9999px,-9999px,0);';

  var img = document.createElement('img');
  img.alt = '';
  img.draggable = false;
  img.src = IDLE_SRC;
  img.style.cssText = 'display:block;width:96px;height:96px;object-fit:contain;pointer-events:none;user-select:none;';
  img.onerror = function () {
    if (img.src.indexOf(FALLBACK_SRC) === -1) {
      img.src = FALLBACK_SRC;
    }
  };
  wrapper.appendChild(img);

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
      img.style.width = settings.cursorSize + 'px';
      img.style.height = settings.cursorSize + 'px';
      wrapper.style.display = 'block';
      wrapper.style.opacity = hasMoved ? '1' : '0';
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

  function renderFrame() {
    if (!settings.enabled) {
      rafId = null;
      return;
    }
    if (hasMoved) {
      var dx = mouseX - curX;
      var dy = mouseY - curY;
      curX += dx * settings.followSpeed;
      curY += dy * settings.followSpeed;

      var tilt = Math.max(-22, Math.min(22, dx * 0.45));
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
        if (settings.enabled) wrapper.style.opacity = '1';
      }
      var target = e.target;
      isHoveringInteractive = Boolean(target && target.closest && target.closest(HOVER_SELECTOR));
    },
    { passive: true }
  );

  document.addEventListener('mouseleave', function () {
    wrapper.style.opacity = '0';
  });

  document.addEventListener('mouseenter', function () {
    if (hasMoved && settings.enabled) wrapper.style.opacity = '1';
  });

  window.addEventListener(
    'mousedown',
    function () {
      if (!settings.enabled) return;
      if (clickTimer) {
        window.clearTimeout(clickTimer);
        clickTimer = null;
      }
      isClicking = true;
      img.src = CLICK_SRC + '?t=' + Date.now();
      clickTimer = window.setTimeout(function () {
        isClicking = false;
        img.src = IDLE_SRC;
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
