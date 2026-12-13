import React from 'react';

const ALL_ID = 'all';

// Multi-select: tap themes to combine them. "All Themes" is exclusive — picking
// it replaces the selection, and picking a single theme afterwards replaces it.
export default function ThemePicker({ themes, value, onChange }) {
  if (!themes || themes.length === 0) {
    return <div className="hint">Loading themes…</div>;
  }
  const selected = value || [];

  function toggle(id) {
    if (id === ALL_ID) {
      onChange(selected.includes(ALL_ID) ? [] : [ALL_ID]);
      return;
    }
    const current = selected.filter((x) => x !== ALL_ID);
    onChange(current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
  }

  const pairTotal = themes
    .filter((t) => selected.includes(t.id))
    .reduce((sum, t) => sum + t.pairCount, 0);

  return (
    <div className="theme-picker">
      <div className="eyebrow">Themes — pick one or more</div>
      <div className="theme-grid">
        {themes.map((t) => {
          const active = selected.includes(t.id);
          return (
            <button
              key={t.id}
              type="button"
              aria-pressed={active}
              className={`theme-card ${active ? 'theme-card-active' : ''}`}
              onClick={() => toggle(t.id)}
            >
              <div className="theme-name">{active ? '✓ ' : ''}{t.name}</div>
              <div className="theme-pairs">{t.pairCount} word pairs</div>
            </button>
          );
        })}
      </div>
      {selected.length > 0 && (
        <div className="hint" style={{ marginTop: 10 }}>
          {selected.includes(ALL_ID)
            ? `Mixing every theme · ${pairTotal} word pairs`
            : `${selected.length} theme${selected.length > 1 ? 's' : ''} selected · ${pairTotal} word pairs`}
        </div>
      )}
    </div>
  );
}
