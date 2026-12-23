import type { ReactNode } from 'react';
import { MicIcon } from './icons.tsx';

/** Shared visual language (S3.8 final): one focus ring, one accent. */
export const FOCUS = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 focus-visible:ring-offset-2';

export function BrandMark({ size = 'md' }: { size?: 'md' | 'lg' }) {
  return (
    <span
      aria-hidden="true"
      className={`flex items-center justify-center bg-indigo-600 text-white ${size === 'lg' ? 'h-12 w-12 rounded-2xl' : 'h-10 w-10 rounded-2xl'}`}
    >
      <MicIcon className={size === 'lg' ? 'h-6 w-6' : 'h-5 w-5'} />
    </span>
  );
}

/** The calm white header used by the workspace and the admin page. */
export default function AppHeader({ title, subtitle, children }: { title: string; subtitle: string; children?: ReactNode }) {
  return (
    <header className="border-b border-stone-200/80 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 xl:px-8">
        <div className="flex items-center gap-3">
          <BrandMark />
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-stone-900">{title}</h1>
            <p className="text-sm text-stone-500">{subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">{children}</div>
      </div>
    </header>
  );
}
