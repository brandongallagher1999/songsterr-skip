// ==UserScript==
// @name         Songsterr – continue + auto-resume + playhead fix
// @match        https://www.songsterr.com/*
// @run-at       document-start
// ==/UserScript==

(function () {
  const style = document.createElement("style");
  style.textContent = `
    .PdDsXq_controlsBlocker,
    [class*="controlsBlocker"],
    form.w_eHuW_modal,
    form[class*="w_eHuW_modal"],
    [class*="modalWithPick"],
    .idrtTa_controlsBlurOverlay,
    ._6jiALa_tabBlurOverlay,
    [class*="controlsBlurOverlay"],
    [class*="tabBlurOverlay"],
    form[class*="_modal"]:has([data-promo-ctas], [class*="continueLink"], [class*="modalWithPick"]),
    [role="dialog"]:has([data-promo-ctas], [class*="continueLink"], [class*="modalWithPick"]),
    [data-ss-blocked="true"],
    [class*="backdrop"]:has([data-ss-blocked="true"]),
    [class*="overlay"]:has([data-ss-blocked="true"]) {
      display: none !important;
      pointer-events: none !important;
      visibility: hidden !important;
    }

    svg use[href*="cursor-playhead"][data-ss-playhead="visible"] {
      visibility: visible !important;
    }

    svg use[href*="cursor-playhead"][data-ss-playhead="hidden"] {
      visibility: hidden !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  let shouldPlay = false;
  let userPaused = false;
  let lastDismissAt = 0;
  let lastDismissTarget = null;
  let resuming = false;
  let lastHref = location.href;

  // Keyed by playhead href. Each line has its own <use>, so element identity
  // changes when Songsterr re-renders a line.
  const lastPositions = new Map();
  let activeHeadHref = null;
  const forcedHeads = new Set();

  let lastScrolledHref = null;
  let lastScrollAt = 0;
  let lastManualScrollAt = 0;

  const PLAY_BTN_SELECTOR =
    '#control-play, button[aria-pressed][aria-label*="Play" i], button[aria-pressed][aria-label*="Pause" i]';
  const playBtn = () => document.querySelector(PLAY_BTN_SELECTOR);
  const isPlaying = () => playBtn()?.getAttribute("aria-pressed") === "true";
  const isPaused = () => playBtn()?.getAttribute("aria-pressed") === "false";

  function handleUserPlayToggle(wasPlaying) {
    if (wasPlaying) {
      shouldPlay = false;
      userPaused = true;
    } else {
      shouldPlay = true;
      userPaused = false;
      // Avoid double-toggling before Songsterr flips aria-pressed to "true".
      resuming = true;
      setTimeout(() => {
        resuming = false;
      }, 250);
    }

    setTimeout(() => {
      if (isPlaying()) {
        shouldPlay = true;
        userPaused = false;
      } else if (wasPlaying && isPaused()) {
        shouldPlay = false;
        userPaused = true;
      }
    }, 50);
  }

  document.addEventListener(
    "click",
    (e) => {
      if (!e.isTrusted) return;
      if (!e.target.closest(PLAY_BTN_SELECTOR)) return;
      handleUserPlayToggle(isPlaying());
    },
    true
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code !== "Space") return;
      if (e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      handleUserPlayToggle(isPlaying());
    },
    true
  );

  const noteManualScroll = () => {
    lastManualScrollAt = Date.now();
  };
  window.addEventListener("wheel", noteManualScroll, { passive: true, capture: true });
  window.addEventListener("touchmove", noteManualScroll, { passive: true, capture: true });

  function resetOnNavigation() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    shouldPlay = false;
    userPaused = false;
    resuming = false;
    activeHeadHref = null;
    lastPositions.clear();
    lastScrolledHref = null;
    lastScrollAt = 0;
    releasePlayheads();
  }

  function hrefOf(h) {
    return h.getAttribute("href") || h.getAttribute("xlink:href") || "";
  }

  function playheadPosition(h) {
    return h.getAttribute("transform") || h.style.transform || h.getAttribute("x") || "";
  }

  function hasPlayheadCoords(pos) {
    return pos.includes("translate") || pos.includes("matrix") || /^-?\d/.test(pos);
  }

  function releasePlayheads() {
    for (const h of forcedHeads) {
      if (h.isConnected) h.removeAttribute("data-ss-playhead");
    }
    forcedHeads.clear();
  }

  // Track Songsterr's own inline visibility without mutating h.style.visibility,
  // so Songsterr's line-wrap signals remain readable when a popup isn't hiding all heads.
  function songsterrVisibleHeads(heads) {
    const explicit = heads.filter((h) => h.style.visibility === "visible");
    if (explicit.length) return explicit;
    const hasHidden = heads.some((h) => h.style.visibility === "hidden");
    if (hasHidden) return heads.filter((h) => h.style.visibility !== "hidden");
    return [];
  }

  function fixPlayhead() {
    if (!userPaused && isPlaying()) shouldPlay = true;

    const heads = [...document.querySelectorAll('use[href*="cursor-playhead"]')];

    if (!shouldPlay) {
      releasePlayheads();
      return null;
    }
    if (!heads.length) return null;

    const moved = [];
    for (const h of heads) {
      const href = hrefOf(h);
      const pos = playheadPosition(h);
      const prev = lastPositions.get(href);

      // One line moved. A popup often stamps a transform onto every line at once;
      // that burst is not a line change.
      if (prev !== undefined && prev !== pos && hasPlayheadCoords(pos)) {
        moved.push(h);
      }
      lastPositions.set(href, pos);
    }

    const visibleHeads = songsterrVisibleHeads(heads);

    if (moved.length === 1) {
      activeHeadHref = hrefOf(moved[0]);
    } else if (moved.length > 1) {
      const visibleMoved = moved.filter((h) => visibleHeads.includes(h));
      if (visibleMoved.length === 1) activeHeadHref = hrefOf(visibleMoved[0]);
    }

    const activeStillThere = heads.some((h) => hrefOf(h) === activeHeadHref);
    if (!activeHeadHref || !activeStillThere) {
      if (visibleHeads.length === 1) {
        activeHeadHref = hrefOf(visibleHeads[0]);
      } else {
        const positioned = heads.filter((h) => hasPlayheadCoords(playheadPosition(h)));
        if (positioned.length === 1) activeHeadHref = hrefOf(positioned[0]);
      }
    }

    // Seek or line wrap: Songsterr hides the old playhead and shows the next one
    // before that line's transform has ticked again.
    if (visibleHeads.length === 1 && hrefOf(visibleHeads[0]) !== activeHeadHref) {
      const activeEl = heads.find((h) => hrefOf(h) === activeHeadHref);
      if (!activeEl || activeEl.style.visibility === "hidden") {
        activeHeadHref = hrefOf(visibleHeads[0]);
      }
    }

    if (!activeHeadHref) return null;

    let activeEl = null;
    for (const h of heads) {
      const isActive = hrefOf(h) === activeHeadHref;
      const desired = isActive ? "visible" : "hidden";
      if (h.getAttribute("data-ss-playhead") !== desired) {
        h.setAttribute("data-ss-playhead", desired);
      }
      forcedHeads.add(h);
      if (isActive) activeEl = h;
    }

    return activeEl;
  }

  function getScrollContainer(el) {
    let cur = el.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      const cs = getComputedStyle(cur);
      const oy = cs.overflowY;
      if (
        (oy === "auto" || oy === "scroll" || oy === "overlay") &&
        cur.scrollHeight > cur.clientHeight + 10
      ) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function getSafeVerticalBand(viewTop, viewBottom) {
    const viewHeight = viewBottom - viewTop;
    let topClearance = Math.min(120, viewHeight * 0.18);
    let bottomClearance = Math.min(90, viewHeight * 0.15);

    const bars = new Set();
    const header = document.querySelector("header");
    if (header) bars.add(header);
    const btn = playBtn();
    if (btn) {
      const bar = btn.closest("header, footer, nav, [class*='controls'], [class*='toolbar'], [class*='player']");
      if (bar) bars.add(bar);
    }

    for (const bar of bars) {
      const cs = getComputedStyle(bar);
      if (cs.position !== "fixed" && cs.position !== "sticky") continue;
      const r = bar.getBoundingClientRect();
      if (r.height <= 0 || r.height > viewHeight * 0.4) continue;
      if (r.top <= viewTop + 40 && r.bottom > viewTop) {
        topClearance = Math.max(topClearance, r.bottom - viewTop + 20);
      } else if (r.bottom >= viewBottom - 40 && r.top < viewBottom) {
        bottomClearance = Math.max(bottomClearance, viewBottom - r.top + 20);
      }
    }

    let safeTop = viewTop + topClearance;
    let safeBottom = viewBottom - bottomClearance;
    if (safeBottom <= safeTop + 60) {
      safeTop = viewTop + viewHeight * 0.2;
      safeBottom = viewBottom - viewHeight * 0.2;
    }
    return { safeTop, safeBottom, viewHeight };
  }

  function followPlayhead(activeEl) {
    if (!shouldPlay || !activeEl || !activeEl.isConnected) return;
    const now = Date.now();
    if (now - lastManualScrollAt < 2000) return;

    const rect = activeEl.getBoundingClientRect();
    if (rect.height <= 0 && rect.width <= 0) return;

    const scroller = getScrollContainer(activeEl);
    const isDocScroller =
      scroller === document.scrollingElement ||
      scroller === document.documentElement ||
      scroller === document.body;

    const cr = isDocScroller
      ? { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth }
      : scroller.getBoundingClientRect();
    const viewTop = Math.max(0, cr.top);
    const viewBottom = Math.min(window.innerHeight, cr.bottom);
    const viewLeft = Math.max(0, cr.left);
    const viewRight = Math.min(window.innerWidth, cr.right);

    if (viewBottom <= viewTop) return;

    const { safeTop, safeBottom, viewHeight } = getSafeVerticalBand(viewTop, viewBottom);

    let deltaY = 0;
    if (rect.top < safeTop || rect.bottom > safeBottom) {
      const bandHeight = safeBottom - safeTop;
      const targetTop =
        rect.height > bandHeight
          ? safeTop
          : safeTop + Math.min(80, bandHeight * 0.2);
      deltaY = rect.top - targetTop;
    }

    let deltaX = 0;
    if (scroller.scrollWidth > scroller.clientWidth + 10) {
      if (rect.left < viewLeft + 24 || rect.right > viewRight - 24) {
        deltaX = rect.left - (viewLeft + (viewRight - viewLeft) * 0.3);
      }
    }

    if (Math.abs(deltaY) < 12 && Math.abs(deltaX) < 12) return;

    const href = hrefOf(activeEl);
    if (href === lastScrolledHref && now - lastScrollAt < 450) return;
    lastScrolledHref = href;
    lastScrollAt = now;

    const behavior = Math.abs(deltaY) > viewHeight * 2.5 ? "auto" : "smooth";
    const opts = { top: deltaY, left: deltaX, behavior };
    if (isDocScroller) window.scrollBy(opts);
    else scroller.scrollBy(opts);
  }

  function isSafeContainer(el) {
    return (
      el &&
      el !== document.documentElement &&
      el !== document.body &&
      el.id !== "app" &&
      el.id !== "apptab" &&
      !el.querySelector('#apptab, #control-play, use[href*="cursor-playhead"]')
    );
  }

  const PROMO_TEXT_RE =
    /continue with sync pauses|continue without|use synth|songsterr plus|get plus|free trial|sync pauses|upgrade to plus|unlock.*plus|play with original audio/i;

  function isPromoModal(el) {
    if (!isSafeContainer(el)) return false;
    if (
      el.matches('[class*="modalWithPick"], form[class*="w_eHuW_modal"]') ||
      el.querySelector('[data-promo-ctas], [class*="continueLink"], [class*="modalWithPick"]')
    ) {
      return true;
    }
    const text = el.textContent || "";
    return text.length > 0 && text.length < 4000 && PROMO_TEXT_RE.test(text);
  }

  function markPromoModals() {
    const candidates = new Set();
    for (const el of document.querySelectorAll(
      '[class*="_modal"], [class*="Modal"], [class*="modalWithPick"], [role="dialog"], [aria-modal="true"]'
    )) {
      candidates.add(el);
    }
    for (const hook of document.querySelectorAll('[data-promo-ctas], [class*="continueLink"]')) {
      const modal = hook.closest('form, [role="dialog"], [aria-modal="true"], [class*="modal" i]');
      if (modal) candidates.add(modal);
    }

    const promoModals = [];
    for (const modal of candidates) {
      if (!isPromoModal(modal)) continue;
      promoModals.push(modal);
      if (modal.getAttribute("data-ss-blocked") !== "true") {
        modal.setAttribute("data-ss-blocked", "true");
      }

      const parent = modal.parentElement;
      if (isSafeContainer(parent)) {
        const cls = typeof parent.className === "string" ? parent.className : "";
        if (/backdrop|overlay|modal/i.test(cls) || getComputedStyle(parent).position === "fixed") {
          if (parent.getAttribute("data-ss-blocked") !== "true") {
            parent.setAttribute("data-ss-blocked", "true");
          }
        }
      }
    }
    return promoModals;
  }

  function isUpgradeAction(el) {
    if (el.tagName === "A") {
      const href = el.getAttribute("href") || "";
      if (
        el.getAttribute("target") === "_blank" ||
        /\/(plus|pricing|subscribe|checkout|login|signup|register)/i.test(href)
      ) {
        return true;
      }
      if (el.origin && el.origin !== location.origin) return true;
    }
    const text = (el.textContent || "").trim();
    if (
      /plus|upgrade|trial|subscribe|buy|unlock/i.test(text) &&
      !/continue|skip|synth|no thanks|later|not now|dismiss|close/i.test(text)
    ) {
      return true;
    }
    return false;
  }

  // Promo UI mounts under #app or portals under body (including modalWithPick).
  function dismissTarget(promoModals) {
    const continueLink = document.querySelector(
      '[class*="continueLink"] a, [class*="continueLink"] button, [class*="continueLink"] [role="button"]'
    );
    if (continueLink && !isUpgradeAction(continueLink)) return continueLink;

    for (const el of document.querySelectorAll('a, button, [role="button"]')) {
      const text = (el.textContent || "").trim();
      if (/continue with sync pauses|continue without|continue with ads|continue for free/i.test(text)) {
        return el;
      }
    }

    for (const modal of promoModals) {
      for (const el of modal.querySelectorAll('a, button, [role="button"]')) {
        if (isUpgradeAction(el)) continue;
        const text = (el.textContent || "").trim();
        if (
          /^use synth$|switch to synth|play with synth|no thanks|maybe later|not now|^skip$|^continue$|dismiss/i.test(
            text
          )
        ) {
          return el;
        }
      }

      for (const el of modal.querySelectorAll('[data-promo-ctas] a, [data-promo-ctas] button')) {
        if (!isUpgradeAction(el)) return el;
      }

      const closeBtn = modal.querySelector(
        'button[aria-label*="close" i], button[aria-label*="dismiss" i], [class*="closeButton"], [class*="closeBtn"]'
      );
      if (closeBtn) return closeBtn;
    }

    return null;
  }

  function dismissPopup() {
    const promoModals = markPromoModals();
    if (
      promoModals.length > 0 &&
      !document.querySelector('[role="dialog"]:not([data-ss-blocked="true"]), [aria-modal="true"]:not([data-ss-blocked="true"])')
    ) {
      if (document.body?.style.overflow === "hidden") document.body.style.removeProperty("overflow");
      if (document.documentElement.style.overflow === "hidden") {
        document.documentElement.style.removeProperty("overflow");
      }
    }

    const target = dismissTarget(promoModals);
    if (!target) return;

    const now = Date.now();
    const cooldown = target === lastDismissTarget ? 800 : 200;
    if (now - lastDismissAt < cooldown) return;
    lastDismissAt = now;
    lastDismissTarget = target;

    target.click();
    // Don't remove DOM nodes — that breaks Songsterr's render state
    setTimeout(() => followPlayhead(fixPlayhead()), 0);
    setTimeout(() => followPlayhead(fixPlayhead()), 16);
    setTimeout(() => followPlayhead(fixPlayhead()), 32);
  }

  function resumeIfNeeded() {
    if (resuming || userPaused || !shouldPlay) return;
    const btn = playBtn();
    if (!btn || !isPaused()) return;

    resuming = true;
    btn.click();
    setTimeout(() => {
      resuming = false;
    }, 250);
  }

  function start() {
    dismissPopup();

    const root = document.body || document.documentElement;

    new MutationObserver((mutations) => {
      resetOnNavigation();
      const shouldCheckPopup = mutations.some(
        (m) => m.type === "childList" || m.attributeName === "class" || m.attributeName === "style"
      );
      if (shouldCheckPopup) dismissPopup();
      followPlayhead(fixPlayhead());
    }).observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "transform"],
    });

    setInterval(() => {
      resetOnNavigation();
      dismissPopup();
      resumeIfNeeded();
      followPlayhead(fixPlayhead());
    }, 16);
  }

  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start);
})();
