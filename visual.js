const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const hero = document.getElementById('home');
const photo = hero.querySelector('.profile-photo');
const theme = document.getElementById('theme-switch');

function setupDaylight() {
  if (!window.gsap || !window.ScrollTrigger || reducedMotion.matches) return;
  gsap.registerPlugin(ScrollTrigger);
  document.body.classList.add('auto-sky');
  const daylight = { amount: 0 };
  const transition = gsap.to(daylight, {
    amount: 1,
    ease: 'none',
    scrollTrigger: {
      trigger: hero,
      start: 'top top',
      end: 'bottom top',
      scrub: true,
      onLeaveBack: () => document.body.classList.remove('light')
    },
    onUpdate() {
      document.body.style.setProperty('--daylight', daylight.amount);
      document.body.classList.toggle('light', daylight.amount > 0.025);
    }
  });
  theme.addEventListener('click', () => {
    document.body.classList.remove('auto-sky');
    transition.scrollTrigger.kill();
    transition.kill();
    document.body.style.removeProperty('--daylight');
  }, { once: true });
}

function setupPortraitTilt() {
  if (reducedMotion.matches || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const rotation = { x: 0, y: 0 };
  const portrait = photo.querySelector('img');
  const target = { x: 0, y: 0 };
  let frame = 0;
  function draw() {
    frame = 0;
    rotation.x += (target.x - rotation.x) * 0.16;
    rotation.y += (target.y - rotation.y) * 0.16;
    portrait.style.transform = 'perspective(1000px) rotateX(' + rotation.x +
      'rad) rotateY(' + rotation.y + 'rad)';
    if (Math.abs(target.x - rotation.x) + Math.abs(target.y - rotation.y) > 0.001) {
      frame = requestAnimationFrame(draw);
    }
  }
  hero.addEventListener('pointermove', event => {
    if (event.pointerType !== 'mouse' || reducedMotion.matches) return;
    const rect = hero.getBoundingClientRect();
    target.x = (0.5 - (event.clientY - rect.top) / rect.height) * 0.15;
    target.y = ((event.clientX - rect.left) / rect.width - 0.5) * 0.2;
    if (!frame) frame = requestAnimationFrame(draw);
  });
  function reset() {
    target.x = target.y = 0;
    if (!frame) frame = requestAnimationFrame(draw);
  }
  hero.addEventListener('pointerleave', reset);
  reducedMotion.addEventListener('change', reset);
}

setupDaylight();
setupPortraitTilt();

document.addEventListener('click', event => {
  const control = event.target.closest('button, .btn, .button');
  if (!control || control.disabled || reducedMotion.matches) return;
  control.animate([
    { scale: 0.97 }, { scale: 1.02, offset: 0.55 }, { scale: 1 }
  ], { duration: 240, easing: 'ease-out' });
});

const clock = document.querySelector('.clock-face');
const localTime = document.getElementById('dhaka-time');
const dhakaTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Dhaka', hour: '2-digit', minute: '2-digit', second: '2-digit'
});

function updateClock() {
  const current = dhakaTime.format(new Date());
  const [hour, minute, second] = current.split(':').map(Number);
  localTime.textContent = current;
  localTime.dateTime = current;
  clock.style.setProperty('--hour', (hour * 30 + minute / 2) + 'deg');
  clock.style.setProperty('--minute', (minute * 6 + second / 10) + 'deg');
  clock.style.setProperty('--second', second * 6 + 'deg');
}
updateClock();
setInterval(updateClock, 1000);

const copyEmail = document.getElementById('copy-email');
if (navigator.clipboard?.writeText) {
  copyEmail.hidden = false;
  let resetCopy;
  copyEmail.addEventListener('click', async () => {
    const email = document.querySelector('#contact a[href^="mailto:"]').href.slice(7);
    try {
      await navigator.clipboard.writeText(email);
      copyEmail.textContent = '✓ Email copied';
    } catch {
      copyEmail.textContent = 'Select email below';
    }
    clearTimeout(resetCopy);
    resetCopy = setTimeout(() => { copyEmail.textContent = 'Copy email'; }, 2500);
  });
}
