/*
 * widget.js — the small always-on-top timer window for desktop.
 *
 * Tries, in order:
 *   1. Document Picture-in-Picture (Chrome / Edge 116+): a real always-on-top
 *      mini window containing normal HTML.
 *   2. Video Picture-in-Picture (Safari, older Chromium): the widget is drawn
 *      on a <canvas>, streamed into a <video>, and that video is popped out.
 *   3. A plain pop-up window (Firefox): small, but NOT always-on-top.
 *
 * Widget.open(getData) — getData() returns
 *   { phase, task, clock, total, next, paused } (all strings/booleans)
 * The widget refreshes itself every second until closed.
 */
(function () {
  let win = null;      // Document PiP window or pop-up window
  let video = null;    // for video PiP
  let timerId = null;
  let getData = null;

  const isOpen = () => !!(win && !win.closed) || !!(video && document.pictureInPictureElement === video);

  async function open(dataFn) {
    getData = dataFn;
    if (isOpen()) return;
    if ('documentPictureInPicture' in window) return openDocPip();
    if (document.pictureInPictureEnabled) return openVideoPip();
    return openPopup();
  }

  function close() {
    clearInterval(timerId); timerId = null;
    if (win && !win.closed) win.close();
    win = null;
    if (video && document.pictureInPictureElement === video) document.exitPictureInPicture();
  }

  /* ---------- 1 + 3: HTML in a separate window ---------- */

  async function openDocPip() {
    win = await window.documentPictureInPicture.requestWindow({ width: 300, height: 170 });
    buildHtml(win);
  }

  function openPopup() {
    win = window.open('', 'planner-timer', 'popup,width=300,height=190');
    if (!win) throw new Error('Pop-up blocked — allow pop-ups for this site.');
    win.document.title = 'Timer';
    buildHtml(win);
  }

  /** Copies our CSS into the other window and renders the widget markup. */
  function buildHtml(w) {
    const doc = w.document;
    const css = [...document.styleSheets]
      .map((sh) => { try { return [...sh.cssRules].map((r) => r.cssText).join('\n'); } catch { return ''; } })
      .join('\n');
    const style = doc.createElement('style');
    style.textContent = css + '\nhtml,body{margin:0;background:#0b0b0c}';
    doc.head.appendChild(style);
    doc.body.innerHTML = `
      <div class="pip">
        <div class="p-phase"></div>
        <div class="p-task"></div>
        <div class="p-clock"></div>
        <div class="p-total"></div>
        <div class="p-next"></div>
      </div>`;
    const el = (c) => doc.querySelector(c);
    const render = () => {
      const d = getData();
      if (!d) { el('.p-phase').textContent = 'Idle'; el('.p-clock').textContent = '--:--'; return; }
      el('.pip').classList.toggle('break', d.phase === 'break');
      el('.p-phase').textContent = (d.paused ? 'Paused · ' : '') + (d.phase === 'break' ? 'Break' : 'Work');
      el('.p-task').textContent = d.task;
      el('.p-clock').textContent = d.clock;
      el('.p-total').textContent = d.total;
      el('.p-next').textContent = d.next ? 'Next: ' + d.next : '';
    };
    render();
    // Use the widget window's own timer: it is visible, so the browser
    // doesn't throttle it the way it throttles a hidden main tab.
    w.setInterval(render, 1000);
    w.addEventListener('pagehide', () => { win = null; });
  }

  /* ---------- 2: canvas -> video -> PiP ---------- */

  async function openVideoPip() {
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 270;
    const ctx = canvas.getContext('2d');
    const draw = () => {
      const d = getData();
      const cs = getComputedStyle(document.documentElement);
      ctx.fillStyle = '#0b0b0c'; ctx.fillRect(0, 0, 480, 270);
      ctx.textBaseline = 'top';
      ctx.fillStyle = '#7c7c82'; ctx.font = '20px system-ui';
      ctx.fillText(d ? (d.paused ? 'PAUSED · ' : '') + (d.phase === 'break' ? 'BREAK' : 'WORK') : 'IDLE', 24, 20);
      ctx.fillStyle = '#ececec'; ctx.font = '26px system-ui';
      ctx.fillText(clip(ctx, d ? d.task : '', 432), 24, 50);
      ctx.fillStyle = d && d.phase === 'break' ? '#7c7c82' : cs.getPropertyValue('--accent').trim() || '#7fd6a8';
      ctx.font = '300 84px system-ui';
      ctx.fillText(d ? d.clock : '--:--', 24, 88);
      ctx.fillStyle = '#7c7c82'; ctx.font = '20px system-ui';
      ctx.fillText(d ? d.total : '', 24, 192);
      ctx.fillText(clip(ctx, d && d.next ? 'Next: ' + d.next : '', 432), 24, 222);
    };
    draw();
    if (!video) {
      video = document.createElement('video');
      video.muted = true; video.playsInline = true;
      video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
      document.body.appendChild(video);
      video.addEventListener('leavepictureinpicture', () => { clearInterval(timerId); timerId = null; });
    }
    video.srcObject = canvas.captureStream();
    await video.play();
    await video.requestPictureInPicture();
    timerId = setInterval(draw, 1000);
  }

  function clip(ctx, text, max) {
    if (ctx.measureText(text).width <= max) return text;
    while (text && ctx.measureText(text + '…').width > max) text = text.slice(0, -1);
    return text + '…';
  }

  window.Widget = { open, close, isOpen };
})();
