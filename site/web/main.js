// Progressive enhancement: the page reads fine without this file.
(() => {
  const root = document.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MAX_SCENE_TILT = 10;
  const MAX_CARD_TILT = 6;

  root.classList.add('js');

  // Star gate: the Mac download unlocks once the repo reaches STAR_GOAL stars.
  const STAR_GOAL = 100;
  const REPO_API = 'https://api.github.com/repos/DansiDanutz/PhoneExplorer';
  const RELEASES_URL = 'https://github.com/DansiDanutz/PhoneExplorer/releases/latest';
  const downloads = document.querySelectorAll('[data-download]');
  downloads.forEach((link) => link.setAttribute('data-locked', ''));
  if (downloads.length && 'fetch' in window) {
    fetch(REPO_API, { headers: { Accept: 'application/vnd.github+json' } })
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`GitHub ${response.status}`))))
      .then(({ stargazers_count: stars }) => {
        if (!Number.isInteger(stars)) return;
        const unlocked = stars >= STAR_GOAL;
        downloads.forEach((link) => {
          const label = link.querySelector('[data-download-label]');
          if (unlocked) {
            link.removeAttribute('data-locked');
            link.href = RELEASES_URL;
            if (label) label.textContent = 'Download for Mac';
          } else if (label) {
            label.textContent = `Download for Mac · ${stars} / ${STAR_GOAL} ★`;
          }
        });
        document.querySelectorAll('[data-download-note]').forEach((note) => {
          if (unlocked) note.textContent = `Unlocked by ${stars} stars. Signed for macOS; on first launch, right-click the app and choose Open.`;
        });
      })
      .catch(() => { /* Offline or rate-limited: the locked button still links to the stargazers page. */ });
  }

  // Reveal sections in 3D as they scroll into view.
  const reveals = document.querySelectorAll('.reveal-3d');
  if (reduceMotion || !('IntersectionObserver' in window)) {
    reveals.forEach((el) => el.classList.add('in'));
  } else {
    const revealer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('in');
        revealer.unobserve(entry.target);
      });
    }, { threshold: 0.08, rootMargin: '0px 0px -6% 0px' });
    reveals.forEach((el) => revealer.observe(el));
  }

  // Videos play only while on screen.
  const videos = document.querySelectorAll('video[autoplay]');
  if ('IntersectionObserver' in window) {
    const player = new IntersectionObserver((entries) => {
      entries.forEach(({ target, isIntersecting }) => {
        if (isIntersecting && !reduceMotion) target.play().catch(() => {});
        else target.pause();
      });
    }, { threshold: 0.25 });
    videos.forEach((video) => player.observe(video));
  }
  if (reduceMotion) videos.forEach((video) => { video.removeAttribute('autoplay'); video.controls = true; });

  if (reduceMotion || !window.matchMedia('(pointer: fine)').matches) return;

  // Pointer parallax: tilt the whole 3D scene toward the cursor.
  const scene = document.querySelector('.scene-tilt');
  let frame = 0;
  window.addEventListener('pointermove', (event) => {
    if (frame || !scene) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const x = event.clientX / window.innerWidth - 0.5;
      const y = event.clientY / window.innerHeight - 0.5;
      scene.style.setProperty('--ry', `${(x * MAX_SCENE_TILT * 2).toFixed(2)}deg`);
      scene.style.setProperty('--rx', `${(-y * MAX_SCENE_TILT).toFixed(2)}deg`);
    });
  }, { passive: true });

  // Screenshot cards lean toward the pointer.
  document.querySelectorAll('.tilt-card').forEach((card) => {
    card.addEventListener('pointermove', (event) => {
      const box = card.getBoundingClientRect();
      const x = (event.clientX - box.left) / box.width - 0.5;
      const y = (event.clientY - box.top) / box.height - 0.5;
      card.style.setProperty('--ty', `${(x * MAX_CARD_TILT * 2).toFixed(2)}deg`);
      card.style.setProperty('--tx', `${(-y * MAX_CARD_TILT * 2).toFixed(2)}deg`);
    });
    card.addEventListener('pointerleave', () => {
      card.style.setProperty('--tx', '0deg');
      card.style.setProperty('--ty', '0deg');
    });
  });
})();
