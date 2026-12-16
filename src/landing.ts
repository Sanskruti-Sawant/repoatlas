import { icons } from './icons';
import { mountHeroMotion } from './hero-motion';

function mountGlassPour(intro: HTMLElement, continuation: HTMLElement, reduceMotion: MediaQueryList) {
  const hero = intro.querySelector<HTMLElement>('.hero')!;
  let frame = 0;
  let lastProgress = -1;
  let lastHeight = 0;

  function draw() {
    frame = 0;
    const top = continuation.getBoundingClientRect().top;
    const height = hero.clientHeight;
    const progress = height && !reduceMotion.matches
      ? Math.max(0, Math.min(1, 1 - top / height))
      : 0;
    const visible = progress > 0 && progress < 1;
    if (lastProgress === progress && lastHeight === height) return;
    lastProgress = progress;
    lastHeight = height;

    const reveal = Math.max(0, Math.min(1, (progress - 0.18) / 0.72));
    const easedReveal = reveal * reveal * (3 - 2 * reveal);
    document.documentElement.style.setProperty('--connect-reveal', easedReveal.toFixed(3));

    const drift = (-24 * progress).toFixed(1) + 'px';
    hero.style.setProperty('--drift', drift);
    continuation.toggleAttribute('data-pouring', visible);
    continuation.style.setProperty('--drift', drift);
    continuation.style.setProperty('--blend-offset', visible ? top.toFixed(2) + 'px' : '0px');
    if (!visible) return;

    const swell = Math.min(1, progress * 9, (1 - progress) * 12);
    const crest: string[] = [];
    const reflection: string[] = [];

    for (let x = 0; x <= 100; x += 2) {
      const t = x / 100;
      const ripple = 5.8 * Math.sin(t * 16 - progress * 10)
        + 2.5 * Math.sin(t * 32 + progress * 13)
        + 1.5 * Math.cos(t * 53 - progress * 7);
      const y = swell * (10 + ripple);
      const shine = 0.7 + 0.22 * (1 + Math.sin(t * 27 - progress * 8));
      crest.push(x + '% ' + y.toFixed(2) + 'px');
      reflection.unshift(x + '% ' + (y + shine).toFixed(2) + 'px');
    }

    continuation.style.setProperty('--continuation-shape', 'polygon(' + [...crest, '100% 100%', '0 100%'].join(',') + ')');
    continuation.style.setProperty('--highlight-shape', 'polygon(' + [...crest, ...reflection].join(',') + ')');
    continuation.style.setProperty('--wave-strength', String(swell));
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule, { passive: true });
  reduceMotion.addEventListener('change', schedule);
  schedule();
}

const intro = document.querySelector<HTMLElement>('#top')!;
const continuation = document.querySelector<HTMLElement>('#connect')!;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const legacyWorkspaceLinks = new Set(['#workspace', '#architecture', '#onboarding', '#repository-files', '#analysis-coverage']);

function redirectLegacyWorkspaceLink() {
  if (legacyWorkspaceLinks.has(location.hash)) {
    location.replace('/workspace' + location.hash);
  }
}

document.querySelectorAll<HTMLElement>('[data-landing-icon]').forEach(element => {
  element.innerHTML = icons[element.dataset.landingIcon || ''] || '';
});

// Keep the repository URL out of navigation history and server access logs.
document.querySelector<HTMLFormElement>('.repo-form')!.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.currentTarget as HTMLFormElement;
  try {
    sessionStorage.setItem('repoatlas:pending', String(new FormData(form).get('repo')));
    location.assign('/workspace#submit');
  } catch {
    location.assign('/workspace#add-repository');
  }
});

window.addEventListener('hashchange', redirectLegacyWorkspaceLink);
redirectLegacyWorkspaceLink();
mountGlassPour(intro, continuation, reduceMotion);
void mountHeroMotion(intro.querySelector<HTMLElement>('.hero')!, continuation, reduceMotion);
