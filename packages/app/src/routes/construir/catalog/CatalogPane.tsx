/** The «Catálogo» tab (SDD-154, decision C1): what there is, examples, what is yours and what is remembered. */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Tabs } from '../../../components/index.js';
import { CatalogList } from './CatalogList.js';
import { Gallery, type GalleryProps } from './Gallery.js';
import { catalogMessages } from './catalog.messages.js';

export interface CatalogPaneProps {
  readonly orgSlug: string;
  readonly projectSlug: string;
  readonly version?: number;
  readonly onUse: GalleryProps['onUse'];
  readonly own?: ReactNode;
  /** A card of the conversation asks for «Propios» to be on screen. */
  readonly showOwn?: boolean;
  readonly preferences: ReactNode;
}

export function CatalogPane({ orgSlug, projectSlug, version = 0, onUse, own = null, showOwn = false, preferences }: CatalogPaneProps): ReactElement {
  const [section, setSection] = useState('list');
  useEffect(() => {
    if (showOwn) setSection('own');
  }, [showOwn]);
  const t = catalogMessages();
  return (
    <Tabs
      ariaLabel={t.sections}
      idPrefix="catalogo"
      activeId={section}
      onChange={setSection}
      tabs={[
        { id: 'list', label: t.catalog, panel: <CatalogList orgSlug={orgSlug} projectSlug={projectSlug} version={version} /> },
        { id: 'gallery', label: t.gallery, panel: <Gallery orgSlug={orgSlug} projectSlug={projectSlug} version={version} onUse={onUse} /> },
        ...(own ? [{ id: 'own', label: t.own, panel: own }] : []),
        { id: 'preferences', label: t.preferences, panel: preferences },
      ]}
    />
  );
}
