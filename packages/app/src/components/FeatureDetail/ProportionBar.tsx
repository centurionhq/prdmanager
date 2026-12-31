/**
 * A single bar split in proportional segments. Drawn as SVG so the widths are attributes, not inline styles;
 * decorative, because the figures are always written next to it.
 */
import type { ReactElement } from 'react';
import styles from './ProportionBar.module.css';

export type ProportionTone = 'closed' | 'open' | 'missing' | 'synced' | 'outOfSync';

export interface ProportionBarProps {
  readonly total: number;
  readonly segments: readonly { readonly tone: ProportionTone; readonly value: number }[];
}

export function ProportionBar({ total, segments }: ProportionBarProps): ReactElement {
  const widths = segments.map((segment) => (total > 0 ? (segment.value / total) * 100 : 0));
  return (
    <svg className={styles.bar} viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">
      {segments.map((segment, index) => (
        <rect key={segment.tone} className={styles[segment.tone]} x={widths.slice(0, index).reduce((sum, width) => sum + width, 0)} y={0} width={widths[index]} height={1} />
      ))}
    </svg>
  );
}
