/** The drawings of the bar's controls, as the artboards have them (`Construir-Lienzo-Edicion*`). */
import type { ReactElement } from 'react';

function Icon({ d, thick = false }: { readonly d: string; readonly thick?: boolean }): ReactElement {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={thick ? 3 : 1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

export const ICONS = {
  align: <Icon d="M3 5h14M3 10h9M3 15h12" />,
  link: <Icon d="M8 12l4-4M7 9l-2 2a3 3 0 004 4l2-2M13 11l2-2a3 3 0 00-4-4l-2 2" />,
  lock: <Icon d="M5 9h10a1 1 0 011 1v6a1 1 0 01-1 1H5a1 1 0 01-1-1v-6a1 1 0 011-1zM7 9V6a3 3 0 016 0v3" />,
  comment: <Icon d="M3 4h14v10H9l-4 3v-3H3z" />,
  adjust: <Icon d="M3 6h9M16 6h1M3 14h1M8 14h9M14 4a2 2 0 100 4 2 2 0 000-4zM6 12a2 2 0 100 4 2 2 0 000-4z" />,
  ask: <Icon d="M10 2l1.8 5.2L17 9l-5.2 1.8L10 16l-1.8-5.2L3 9l5.2-1.8z" />,
  list: <Icon d="M7 5h10M7 10h10M7 15h10M3 5h.01M3 10h.01M3 15h.01" />,
  image: <Icon d="M4 4h12a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V5a1 1 0 011-1zM3 13l4-4 4 4 2-2 4 4" />,
  alt: <Icon d="M3 15l3-9 3 9M4 12h4M12 6v9h4" />,
  row: <Icon d="M3 6h6v8H3zM11 6h6v8h-6z" />,
  column: <Icon d="M6 3h8v6H6zM6 11h8v6H6z" />,
} as const;
