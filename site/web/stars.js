// A 3D starfield behind the whole page: stars drift toward the viewer and
// stretch into warp streaks while the page scrolls, like the film's chapter cuts.
// Progressive enhancement: without this file the page keeps its plain dark ground.
(() => {
  const canvas = document.getElementById('stars');
  const context = canvas && canvas.getContext('2d');
  if (!context) return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PIXELS_PER_STAR = 2600;
  const MAX_STARS = 900;
  const DEPTH = 1000;
  const FOCAL = 420;
  const CRUISE_SPEED = 0.35;
  const WARP_PER_SCROLL_PX = 0.9;
  const MAX_WARP = 22;
  const STREAK_ALPHA = 0.5;
  const MAX_STREAK = 36;
  const WARP_DECAY = 0.9;
  const MAX_DPR = 2;
  const TINTS = ['255,255,255', '216,255,99', '120,214,255', '255,214,170'];

  let width = 0;
  let height = 0;
  let stars = [];
  let warp = 0;
  let lastScroll = window.scrollY;
  let running = false;

  // Seeded so every visit opens on the same sky.
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const makeStar = (z) => ({
    x: (random() - 0.5) * 2,
    y: (random() - 0.5) * 2,
    z,
    size: 0.4 + random() * 1.3,
    tint: TINTS[random() < 0.82 ? 0 : 1 + Math.floor(random() * 3)],
  });

  const resize = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_DPR);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const count = Math.min(MAX_STARS, Math.round((width * height) / PIXELS_PER_STAR));
    seed = 7;
    stars = Array.from({ length: count }, () => makeStar(1 + random() * DEPTH));
  };

  const project = (star, z) => {
    const scale = FOCAL / z;
    return [width / 2 + star.x * width * scale, height / 2 + star.y * height * scale, scale];
  };

  const draw = (speed) => {
    context.clearRect(0, 0, width, height);
    const streak = Math.min(speed * 2.2, MAX_STREAK);
    for (const star of stars) {
      const [x, y, scale] = project(star, star.z);
      if (x < -50 || x > width + 50 || y < -50 || y > height + 50) continue;
      const near = 1 - star.z / DEPTH;
      const isStreak = streak > 1.5;
      const alpha = Math.min(1, 0.15 + near * 1.1) * (isStreak ? STREAK_ALPHA : 1);
      const radius = Math.max(0.35, star.size * scale * 0.9);
      context.strokeStyle = context.fillStyle = `rgba(${star.tint},${alpha.toFixed(3)})`;
      if (isStreak) {
        const [tailX, tailY] = project(star, star.z + streak);
        context.lineWidth = radius * 1.4;
        context.beginPath();
        context.moveTo(tailX, tailY);
        context.lineTo(x, y);
        context.stroke();
      } else {
        context.beginPath();
        context.arc(x, y, radius, 0, Math.PI * 2);
        context.fill();
      }
    }
  };

  const resetStar = (star, z) => {
    star.x = (random() - 0.5) * 2;
    star.y = (random() - 0.5) * 2;
    star.z = z;
    star.size = 0.4 + random() * 1.3;
    star.tint = TINTS[random() < 0.82 ? 0 : 1 + Math.floor(random() * 3)];
    return star;
  };

  const advance = (speed) => {
    for (let i = 0; i < stars.length; i += 1) {
      const star = stars[i];
      if (star.z - speed > 1) star.z -= speed;
      else resetStar(star, DEPTH);
    }
  };

  const tick = () => {
    if (!running) return;
    const scroll = window.scrollY;
    warp = Math.min(MAX_WARP, warp * WARP_DECAY + Math.abs(scroll - lastScroll) * WARP_PER_SCROLL_PX * (1 - WARP_DECAY));
    lastScroll = scroll;
    const speed = CRUISE_SPEED + warp;
    advance(speed);
    draw(speed);
    requestAnimationFrame(tick);
  };

  const start = () => {
    if (running || reduceMotion) return;
    running = true;
    requestAnimationFrame(tick);
  };

  resize();
  draw(0);
  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    if (resizeFrame) return;
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      resize();
      draw(0);
    });
  }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) running = false;
    else start();
  });
  start();
})();
