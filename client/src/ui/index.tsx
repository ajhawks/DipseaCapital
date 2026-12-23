import { lazy, Suspense, useState, type ComponentType } from 'react';
import type { WorkspaceProps } from './types.ts';

/**
 * UI variant switch (S3.8). Pick with `?ui=a|b|c|classic`; the choice is
 * remembered in localStorage. Every variant uses the same hooks and API, so only
 * the presentation differs. Removed once the owner picks one.
 */

export const VARIANTS = {
  classic: { label: 'Classic', load: lazy(() => import('./classic/Workspace.tsx')) },
  a: { label: 'A · Terminal', load: lazy(() => import('./a/Workspace.tsx')) },
  b: { label: 'B · Cards', load: lazy(() => import('./b/Workspace.tsx')) },
  c: { label: 'C · Voice-first', load: lazy(() => import('./c/Workspace.tsx')) },
} satisfies Record<string, { label: string; load: ComponentType<WorkspaceProps> }>;

export type VariantId = keyof typeof VARIANTS;
const STORAGE_KEY = 'ui-variant';
const isVariant = (v: string | null): v is VariantId => v !== null && v in VARIANTS;

function initialVariant(): VariantId {
  const fromUrl = new URLSearchParams(window.location.search).get('ui');
  if (isVariant(fromUrl)) {
    localStorage.setItem(STORAGE_KEY, fromUrl);
    return fromUrl;
  }
  const saved = localStorage.getItem(STORAGE_KEY);
  return isVariant(saved) ? saved : 'classic';
}

function VariantSwitcher({ value, onChange }: { value: VariantId; onChange: (v: VariantId) => void }) {
  return (
    <div className="fixed bottom-3 left-3 z-50 flex gap-1 rounded-full bg-black/70 p-1 text-xs text-white shadow-lg" role="group" aria-label="Design preview">
      {(Object.keys(VARIANTS) as VariantId[]).map((id) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === value}
          onClick={() => onChange(id)}
          className={`rounded-full px-2.5 py-1 ${id === value ? 'bg-white text-black' : 'hover:bg-white/20'}`}
        >
          {VARIANTS[id].label}
        </button>
      ))}
    </div>
  );
}

export default function Workspace(props: WorkspaceProps) {
  const [variant, setVariant] = useState<VariantId>(initialVariant);
  const View = VARIANTS[variant].load;
  const choose = (v: VariantId) => {
    localStorage.setItem(STORAGE_KEY, v);
    setVariant(v);
  };
  return (
    <>
      <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
        <View {...props} />
      </Suspense>
      <VariantSwitcher value={variant} onChange={choose} />
    </>
  );
}
