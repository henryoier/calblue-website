// Keep the preloaded opening shot and the static signup links usable without JavaScript.
(() => {
  const frame = document.querySelector('[data-hero-photos]');
  if (!frame) return;
  const shots = [...frame.querySelectorAll('img')];
  const controls = frame.querySelector('.hero-controls');
  const rotate = controls.querySelector('[data-rotate]');
  const credit = frame.querySelector('.hero-credit');
  const position = frame.querySelector('.hero-position');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const failed = new Set();
  const interval = 7000;
  let current = 0;
  let playing = !reduced.matches;
  let visible = true;
  let timer;
  let request = 0;
  let fade;

  const schedule = () => {
    clearTimeout(timer);
    if (!visible || document.hidden) {
      if (playing) request++;
      return;
    }
    if (playing && !controls.hidden) timer = setTimeout(() => move(1), interval);
  };
  const playback = (on) => {
    playing = on;
    request++; // A pending download must not advance the photo after Pause.
    rotate.classList.toggle('paused', !on);
    rotate.setAttribute('aria-label', on ? 'Pause slideshow' : 'Play slideshow');
    position.setAttribute('aria-live', on ? 'off' : 'polite');
    schedule();
  };
  // The shared script substitutes a local picture if the opening request fails.
  // Do not clear a different match's credit if that error arrives after a swipe.
  const caption = (shot) => {
    credit.hidden = !shot.dataset.credit;
    credit.textContent = shot.dataset.credit || '';
  };
  const show = (index) => {
    const previous = shots[current];
    const next = shots[index];
    if (fade) {
      fade.onfinish = null;
      fade.cancel();
    }
    for (const shot of shots) {
      shot.classList.remove('leaving');
      shot.hidden = shot !== next;
      shot.setAttribute('aria-hidden', String(shot !== next));
    }
    if (!reduced.matches && next.animate) {
      previous.hidden = false;
      previous.classList.add('leaving');
      fade = previous.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 520, easing: 'ease-in-out' });
      fade.onfinish = () => { previous.hidden = true; previous.classList.remove('leaving'); };
    }
    current = index;
    caption(next);
    position.textContent = [index + 1, shots.length].map(n => String(n).padStart(2, '0')).join(' / ');
  };
  // Load only the requested frame. A slow or missing photo never replaces a good one.
  async function move(direction) {
    clearTimeout(timer);
    const id = ++request;
    for (let step = 1; step < shots.length; step++) {
      const index = (current + direction * step + shots.length) % shots.length;
      const next = shots[index];
      if (failed.has(next)) continue;
      if (!next.hasAttribute('src')) next.src = next.dataset.src;
      let timeout;
      try {
        await Promise.race([
          next.decode(),
          new Promise((_, reject) => { timeout = setTimeout(reject, 10000); }),
        ]);
      } catch {
        if (id !== request) return;
        failed.add(next);
        continue;
      } finally {
        clearTimeout(timeout);
      }
      if (id !== request) return;
      show(index);
      schedule();
      return;
    }
    controls.hidden = true;
  }
  const choose = (direction) => { playback(false); move(direction); };
  controls.querySelector('[data-previous]').addEventListener('click', () => choose(-1));
  controls.querySelector('[data-next]').addEventListener('click', () => choose(1));
  rotate.addEventListener('click', () => playback(!playing));
  controls.addEventListener('focusin', (event) => {
    if (event.target.matches(':focus-visible')) playback(false);
  });
  controls.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      choose(event.key === 'ArrowRight' ? 1 : -1);
    }
  });

  let start;
  frame.addEventListener('pointerdown', (event) => {
    start = event.isPrimary && event.pointerType !== 'mouse' && !controls.contains(event.target) ? event : null;
  });
  frame.addEventListener('pointercancel', () => { start = null; });
  frame.addEventListener('pointerup', (event) => {
    if (start?.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.clientX;
    const dy = event.clientY - start.clientY;
    start = null;
    if (Math.abs(dx) > Math.max(42, Math.abs(dy) * 1.5)) choose(dx < 0 ? 1 : -1);
  });
  reduced.addEventListener('change', () => { if (reduced.matches) playback(false); });
  document.addEventListener('visibilitychange', schedule);
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      schedule();
    }).observe(frame);
  }
  controls.hidden = false;
  playback(playing);
})();
