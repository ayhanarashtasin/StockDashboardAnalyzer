// OLED Dark-first theme with Light mode toggle. Colors live in CSS light-dark();
// charts read resolved tokens through getTokens().

const meta = document.querySelector('meta[name="color-scheme"]');

const rendered = () => (meta.content === 'light' ? 'light' : 'dark');

export function initTheme(onChange) {
  const button = document.getElementById('theme-toggle');
  const sync = () => button.setAttribute('aria-label', `Switch to ${rendered() === 'dark' ? 'light' : 'dark'} theme`);

  button.addEventListener('click', () => {
    const target = rendered() === 'dark' ? 'light' : 'dark';
    try {
      localStorage.setItem('color-scheme', target);
    } catch { /* storage blocked */ }
    meta.content = target;
    sync();
    onChange();
  });

  addEventListener('storage', (e) => {
    if (e.key !== 'color-scheme') return;
    meta.content = e.newValue === 'light' ? 'light' : 'dark';
    sync();
    onChange();
  });
  sync();
}

let probe;
function cssColor(name) {
  if (!probe) {
    probe = document.createElement('span');
    probe.style.display = 'none';
    document.body.append(probe);
  }
  probe.style.color = `var(${name})`;
  return getComputedStyle(probe).color;
}

/** Resolved colors for canvas charts (re-read after every theme change). */
export function getTokens() {
  return {
    stock: cssColor('--series-1'),
    profit: cssColor('--series-2'),
    s3: cssColor('--series-3'),
    s4: cssColor('--series-4'),
    s5: cssColor('--series-5'),
    s6: cssColor('--series-6'),
    good: cssColor('--up'),
    bad: cssColor('--down'),
    ink: cssColor('--ink'),
    ink2: cssColor('--ink-2'),
    muted: cssColor('--muted'),
    grid: cssColor('--grid'),
    axis: cssColor('--axis'),
    surface: cssColor('--surface'),
    surface2: cssColor('--surface-2'),
  };
}
