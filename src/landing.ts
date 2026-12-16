import { icons } from './icons';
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

const plot = document.querySelector<HTMLElement>('.plot')!;
const nodes = Array.from(plot.querySelectorAll('button'));
const wires = plot.querySelectorAll('path');
const info = document.querySelector<HTMLAnchorElement>('#definition')!;
const note = document.querySelector<HTMLElement>('#explain')!;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const names = nodes.map(button => button.textContent!);
type DemoFunction = {name:string; path:string; line:number; documentation?:string};
let functions: DemoFunction[] = [];
let timer = 0;
let step = 2;
function select(index: number) {
  step = index;
  const fn = functions.find(f => f.name === names[index]);
  nodes.forEach((button, i) => {
    button.setAttribute('aria-pressed', String(i === index));
    button.classList.toggle('ancestor', i < index && i < 3);
  });
  wires.forEach((wire, i) => wire.classList.toggle('lit', i === index - 1 || (i < 2 && i < index)));
  info.textContent = fn ? fn.path + ':' + fn.line + ' ↗' : names[index] + '() ↗';
  info.href = '/workspace?analysis=demo&symbol=' + encodeURIComponent(names[index]) + '#architecture';
  note.textContent = fn?.documentation || 'Select a function to inspect the order flow.';
}
function stop() {
  clearInterval(timer);
  timer = 0;
  play.innerHTML = icons.route + ' Trace order';
}
nodes.forEach((button, i) => {
  button.textContent += '()';
  button.onclick = () => { stop(); select(i); };
});
play.onclick = () => {
  if (timer) return stop();
  select(0);
  play.textContent = 'Pause trace';
  timer = window.setInterval(() => {
    select(step + 1);
    if (step === nodes.length - 1) stop();
  }, 1850);
};
plot.onpointermove = event => {
  if (reduce.matches || event.pointerType !== 'mouse') return;
  const rect = plot.getBoundingClientRect();
  plot.style.transform = 'perspective(950px) rotateX(' + (2 - 4 * (event.clientY - rect.top) / rect.height) + 'deg) rotateY(' + (5 * (event.clientX - rect.left) / rect.width - 2.5) + 'deg)';
};
plot.onpointerleave = () => { plot.style.transform = ''; };
select(step);
fetch('/api/analyses/demo/graph').then(r => r.json()).then(data => {
  functions = data.functions || [];
  select(step);
}).catch(() => { note.textContent = 'Open the example workspace to explore the code.'; });
