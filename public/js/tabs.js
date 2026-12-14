// Accessible single-row tablist (roving tabindex, arrow keys, hidden="until-found" + beforematch).

export function createTabs(tablist, onChange) {
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  const panels = new Map(tabs.map((t) => [t, document.getElementById(t.dataset.panel)]));
  let active = tabs.find((t) => t.getAttribute('aria-selected') === 'true') ?? tabs[0];

  function activate(tab, { focus = false } = {}) {
    if (!tab || !panels.has(tab)) return;
    active = tab;
    for (const t of tabs) {
      const selected = t === tab;
      t.setAttribute('aria-selected', String(selected));
      t.tabIndex = selected ? 0 : -1;
      const panel = panels.get(t);
      if (panel) {
        if (selected) panel.removeAttribute('hidden');
        else panel.setAttribute('hidden', 'until-found');
      }
    }
    if (focus) tab.focus();
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
    onChange?.(tab.dataset.panel);
  }

  tablist.addEventListener('click', (e) => {
    const tab = e.target.closest('[role="tab"]');
    if (tab) activate(tab);
  });

  tablist.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(document.activeElement);
    if (i === -1) return;
    let next = -1;
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = tabs.length - 1;
    if (next !== -1) {
      e.preventDefault();
      activate(tabs[next], { focus: true });
    }
  });

  for (const [tab, panel] of panels) {
    panel?.addEventListener('beforematch', () => activate(tab));
  }

  if (!CSS.supports('animation-timeline', 'scroll()') && typeof IntersectionObserver === 'function' && tabs.length > 1) {
    const first = tabs[0];
    const last = tabs[tabs.length - 1];
    const observer = new IntersectionObserver((entries) => {
      for (const { target, intersectionRatio } of entries) {
        tablist.classList.toggle(target === first ? 'more-start' : 'more-end', intersectionRatio < 0.99);
      }
    }, { root: tablist, threshold: 0.99, rootMargin: '1px' });
    observer.observe(first);
    observer.observe(last);
  }

  return {
    select(panelId) {
      const target = tabs.find((t) => t.dataset.panel === panelId);
      if (target) activate(target);
    },
    get current() {
      return active?.dataset.panel ?? null;
    },
  };
}
