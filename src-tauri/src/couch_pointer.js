/* Full Screen Mode virtual pointer injected into embedded child webviews.
 *
 * The launcher's gamepad loop calls window.__efxlveCouchPointer(action, dx, dy)
 * through a small Rust command. Nothing here reads launcher IPC or exposes
 * data to the page; it only draws a pointer and dispatches DOM mouse events.
 */
(function () {
  try {
    if (window.top !== window.self) return;
  } catch (_) {
    return;
  }
  if (window.__efxlveCouchPointer) return;

  var pointer = null;
  var pos = { x: 0, y: 0 };
  var positioned = false;
  var clickTimer = 0;

  function ensure() {
    if (pointer && pointer.isConnected) return pointer;
    pointer = document.getElementById("__efxlve-couch-pointer");
    if (!pointer) {
      pointer = document.createElement("div");
      pointer.id = "__efxlve-couch-pointer";
      pointer.setAttribute("aria-hidden", "true");
      var style = pointer.style;
      style.setProperty("position", "fixed", "important");
      style.setProperty("left", "0", "important");
      style.setProperty("top", "0", "important");
      style.setProperty("width", "30px", "important");
      style.setProperty("height", "30px", "important");
      style.setProperty("border-radius", "50%", "important");
      style.setProperty("border", "3px solid #ffffff", "important");
      style.setProperty("background", "rgba(0, 0, 0, 0.22)", "important");
      style.setProperty("box-shadow", "0 0 0 2px rgba(0, 0, 0, 0.72), 0 0 0 5px rgba(255, 255, 255, 0.2), 0 8px 22px rgba(0, 0, 0, 0.55)", "important");
      style.setProperty("pointer-events", "none", "important");
      style.setProperty("z-index", "2147483647", "important");
      style.setProperty("box-sizing", "border-box", "important");
      style.setProperty("display", "block", "important");
      style.setProperty("opacity", "1", "important");
      style.setProperty("transition", "transform 34ms linear, opacity 120ms ease", "important");
      style.setProperty("will-change", "transform", "important");
      style.setProperty("transform", "translate3d(-100px, -100px, 0)", "important");
      var dot = document.createElement("span");
      dot.style.setProperty("position", "absolute", "important");
      dot.style.setProperty("left", "50%", "important");
      dot.style.setProperty("top", "50%", "important");
      dot.style.setProperty("width", "4px", "important");
      dot.style.setProperty("height", "4px", "important");
      dot.style.setProperty("margin", "-2px 0 0 -2px", "important");
      dot.style.setProperty("border-radius", "50%", "important");
      dot.style.setProperty("background", "#ffffff", "important");
      pointer.appendChild(dot);
      (document.body || document.documentElement).appendChild(pointer);
    }
    if (!positioned) center();
    return pointer;
  }

  function paint() {
    if (!pointer) return;
    pointer.style.setProperty(
      "transform",
      "translate3d(" + Math.round(pos.x - 15) + "px, " + Math.round(pos.y - 15) + "px, 0)",
      "important",
    );
  }

  function center() {
    pos.x = Math.max(15, Math.round(window.innerWidth / 2));
    pos.y = Math.max(15, Math.round(window.innerHeight / 2));
    positioned = true;
    paint();
  }

  function show() {
    ensure();
    pointer.style.setProperty("opacity", "1", "important");
  }

  function hide() {
    if (pointer) pointer.style.setProperty("opacity", "0", "important");
  }

  function move(dx, dy) {
    ensure();
    pos.x = Math.max(0, Math.min(Math.max(0, window.innerWidth - 1), pos.x + Number(dx || 0)));
    pos.y = Math.max(0, Math.min(Math.max(0, window.innerHeight - 1), pos.y + Number(dy || 0)));
    paint();
  }

  function deepestElement(doc, x, y, depth) {
    var el = doc.elementFromPoint(x, y);
    var guard = 0;
    while (el && el.shadowRoot && guard < 16) {
      guard += 1;
      var inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (el && el.tagName === "IFRAME" && depth < 4) {
      try {
        var frameDoc = el.contentDocument;
        if (frameDoc) {
          var rect = el.getBoundingClientRect();
          var nested = deepestElement(frameDoc, x - rect.left, y - rect.top, depth + 1);
          if (nested) return nested;
        }
      } catch (_) {
        /* Cross-origin frames stay on the iframe element. */
      }
    }
    return el;
  }

  function targetAt() {
    // The cursor already has pointer-events:none, so probing never needs to
    // toggle display and force a synchronous layout on every click/scroll.
    return deepestElement(document, pos.x, pos.y, 0) || document.documentElement;
  }

  function mouseEvent(type, extra) {
    var init = {
      view: window,
      bubbles: true,
      cancelable: true,
      clientX: pos.x,
      clientY: pos.y,
      screenX: pos.x,
      screenY: pos.y,
      button: 0,
      buttons: extra && extra.buttons ? extra.buttons : 0,
      detail: 1,
    };
    function build(ctor, options) {
      try {
        return new ctor(type, options);
      } catch (_) {
        var noView = Object.assign({}, options);
        delete noView.view;
        try {
          return new ctor(type, noView);
        } catch (_) {
          return null;
        }
      }
    }
    if (type.indexOf("pointer") === 0 && typeof PointerEvent === "function") {
      var pointerEv = build(
        PointerEvent,
        Object.assign({ pointerId: 1, pointerType: "mouse", isPrimary: true }, init),
      );
      if (pointerEv) return pointerEv;
    }
    if (typeof MouseEvent === "function") return build(MouseEvent, init);
    return null;
  }

  function dispatch(el, type, buttons) {
    var ev = mouseEvent(type, { buttons: buttons });
    if (ev) {
      try {
        el.dispatchEvent(ev);
      } catch (_) {
        /* A hostile page listener must not break the pointer loop. */
      }
    }
  }

  function click() {
    ensure();
    var el = targetAt();
    if (!el) return;
    dispatch(el, "pointerover");
    dispatch(el, "mouseover");
    dispatch(el, "pointermove");
    dispatch(el, "mousemove");
    dispatch(el, "pointerdown", 1);
    dispatch(el, "mousedown", 1);
    try {
      if (typeof el.focus === "function") el.focus({ preventScroll: true });
    } catch (_) {}
    dispatch(el, "pointerup");
    dispatch(el, "mouseup");
    dispatch(el, "click");
    if (pointer) {
      pointer.style.setProperty("border-color", "#9ca3af", "important");
      window.clearTimeout(clickTimer);
      clickTimer = window.setTimeout(function () {
        if (pointer) pointer.style.setProperty("border-color", "#ffffff", "important");
      }, 110);
    }
  }

  function scroll(dx, dy) {
    ensure();
    var el = targetAt();
    var view = el && el.ownerDocument ? el.ownerDocument.defaultView || window : window;
    var node = el;
    var remainingX = Number(dx || 0);
    var remainingY = Number(dy || 0);
    while (node && node !== document.body && node !== document.documentElement) {
      var style = view.getComputedStyle(node);
      var canY = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4;
      var canX = /(auto|scroll)/.test(style.overflowX) && node.scrollWidth > node.clientWidth + 4;
      if (Math.abs(remainingY) > 0.5 && canY) {
        var beforeY = node.scrollTop;
        node.scrollTop += remainingY;
        remainingY -= node.scrollTop - beforeY;
      }
      if (Math.abs(remainingX) > 0.5 && canX) {
        var beforeX = node.scrollLeft;
        node.scrollLeft += remainingX;
        remainingX -= node.scrollLeft - beforeX;
      }
      if (Math.abs(remainingX) <= 0.5 && Math.abs(remainingY) <= 0.5) return;
      if (node.parentElement) {
        node = node.parentElement;
      } else if (node.getRootNode && node.getRootNode().host) {
        node = node.getRootNode().host;
      } else {
        break;
      }
    }
    // Once the inner box reaches its end, scroll the page with what is left.
    var pageWindow =
      (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
    try {
      pageWindow.scrollBy(remainingX, remainingY);
    } catch (_) {
      window.scrollBy(remainingX, remainingY);
    }
  }

  window.__efxlveCouchPointer = function (action, a, b) {
    try {
      if (action === "show") show();
      else if (action === "hide") hide();
      else if (action === "center") {
        ensure();
        center();
      } else if (action === "move") move(a, b);
      else if (action === "click") click();
      else if (action === "scroll") scroll(Number(a || 0), Number(b || 0));
      else if (action === "back") window.history.back();
    } catch (_) {
      /* Never break the host page. */
    }
  };
})();
