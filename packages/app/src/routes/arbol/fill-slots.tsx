import { Fragment, type ReactNode } from 'react';

/** Puts elements where a translated sentence says `{name}`, so each language keeps its own word order. */
export function fillSlots(template: string, slots: Readonly<Record<string, ReactNode>>): ReactNode {
  return template.split(/\{(\w+)\}/).map((part, index) => <Fragment key={index}>{index % 2 === 1 ? slots[part] : part}</Fragment>);
}
