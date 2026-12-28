/**
 * What the board needs from the server (WO-1133, SDD-160): the files of each design and the signed address of
 * each live screen, a few requests at a time. A screen is asked for again only when its own file changes, when
 * a stylesheet or image of its design does, or when screens are added or removed (the sanitizer keeps a link
 * only to a screen that exists). An address is forgotten with its frame: a link lasts 10 minutes.
 */
import { useEffect, useRef, useState } from 'react';
import type { DesignFile, DesignProject } from '@prdm/contracts';
import { getDesign, requestDesignPreview } from '../../api/design.js';
import { errorMessage } from '../../api/error-message.js';
import { frameKey } from '../../components/DesignBoard/board-layout.js';
import type { BoardScreen } from '../../components/DesignBoard/DesignBoard.js';

const AT_ONCE = 4;

interface Detail {
  readonly revision: number;
  readonly files: readonly DesignFile[];
}

interface Address {
  readonly src: string | null;
  readonly error: string | null;
}

/** A design whose row is drawn as it was at an earlier revision. */
export interface ViewedRevision {
  readonly designId: string;
  readonly revision: number;
  readonly files: readonly DesignFile[];
}

export interface BoardFramesDesign {
  readonly id: string;
  readonly title: string;
  readonly screens: readonly BoardScreen[];
}

export interface BoardFrames {
  /** Every design, with the screens it is known to have. */
  readonly designs: readonly BoardFramesDesign[];
  /** Why the screens of some design could not be listed. */
  readonly error: string | null;
  readonly reload: () => void;
  readonly retry: (key: string) => void;
}

/** Runs what it is given, `max` at a time, in order. */
function limiter(max: number): (task: () => Promise<unknown>) => void {
  const waiting: (() => Promise<unknown>)[] = [];
  let running = 0;
  const next = (): void => {
    if (running >= max) return;
    const task = waiting.shift();
    if (!task) return;
    running += 1;
    void task().finally(() => {
      running -= 1;
      next();
    });
  };
  return (task) => {
    waiting.push(task);
    next();
  };
}

const isScreen = (file: DesignFile): boolean => file.path.endsWith('.html');

/** What a screen of a design is served from: any change here means a new address. */
function stampOf(files: readonly DesignFile[], file: DesignFile): string {
  const shared = files.filter((other) => /\.(css|svg)$/.test(other.path)).map((other) => `${other.path}@${other.version}`);
  return [file.version, ...shared, ...files.filter(isScreen).map((other) => other.path)].join('|');
}

export function useBoardFrames(orgSlug: string, projectSlug: string, designs: readonly DesignProject[], live: readonly string[], viewing: ViewedRevision | null = null): BoardFrames {
  const [details, setDetails] = useState<Readonly<Record<string, Detail>>>({});
  const [addresses, setAddresses] = useState<Readonly<Record<string, Address>>>({});
  const [failed, setFailed] = useState<Readonly<Record<string, string>>>({});
  const [attempt, setAttempt] = useState(0);
  /** What was last asked for, so that an answer that arrives late is ignored. */
  const askedDetails = useRef(new Map<string, string>());
  const askedAddresses = useRef(new Map<string, { readonly stamp: string }>());
  const queue = useRef<ReturnType<typeof limiter> | null>(null);
  queue.current ??= limiter(AT_ONCE);
  const versions = designs.map((design) => `${design.id}:${design.revision}`).join();
  const viewed = viewing ? `${viewing.designId}@${viewing.revision}` : '';

  /** What the row of a design shows: its files now, or those of the revision being looked at. */
  function shownOf(id: string): { readonly files: readonly DesignFile[]; readonly revision: number | undefined } {
    // A revision listed without its files keeps the screens the design has now.
    if (viewing?.designId === id) return { files: viewing.files.length > 0 ? viewing.files : (details[id]?.files ?? []), revision: viewing.revision };
    return { files: details[id]?.files ?? [], revision: undefined };
  }
  const stampIn = (revision: number | undefined, files: readonly DesignFile[], file: DesignFile): string => `${revision ?? ''}~${stampOf(files, file)}`;

  useEffect(() => {
    for (const { id, revision } of designs) {
      const wanted = `${revision}`;
      if (askedDetails.current.get(id) === wanted) continue;
      askedDetails.current.set(id, wanted);
      queue.current!(() =>
        getDesign(orgSlug, projectSlug, id).then(
          ({ files }) => {
            if (askedDetails.current.get(id) !== wanted) return;
            setDetails((all) => ({ ...all, [id]: { revision, files } }));
            setFailed(({ [id]: _cleared, ...rest }) => rest);
          },
          (error: unknown) => {
            if (askedDetails.current.get(id) === wanted) setFailed((all) => ({ ...all, [id]: errorMessage(error) }));
          },
        ),
      );
    }
  }, [orgSlug, projectSlug, versions, attempt]);

  useEffect(() => {
    const wanted = new Map(
      designs.flatMap(({ id }) => {
        const { files, revision } = shownOf(id);
        return files.filter(isScreen).map((file) => [frameKey(id, file.path), { id, path: file.path, revision, stamp: stampIn(revision, files, file) }] as const);
      }),
    );
    const alive = new Set(live);
    for (const key of askedAddresses.current.keys()) if (!alive.has(key)) askedAddresses.current.delete(key);
    setAddresses((all) => (Object.keys(all).every((key) => alive.has(key)) ? all : Object.fromEntries(Object.entries(all).filter(([key]) => alive.has(key)))));

    for (const key of live) {
      const screen = wanted.get(key);
      if (!screen || askedAddresses.current.get(key)?.stamp === screen.stamp) continue;
      // Compared by identity: a screen that left and came back is asked for anew, with the same stamp.
      const asked = { stamp: screen.stamp };
      askedAddresses.current.set(key, asked);
      const current = (): boolean => askedAddresses.current.get(key) === asked;
      queue.current!(async () => {
        if (!current()) return;
        await requestDesignPreview(orgSlug, projectSlug, screen.id, screen.revision === undefined ? { path: screen.path } : { path: screen.path, revision: screen.revision }).then(
          ({ url }) => {
            if (current()) setAddresses((all) => ({ ...all, [key]: { src: url, error: null } }));
          },
          (error: unknown) => {
            if (current()) setAddresses((all) => ({ ...all, [key]: { src: null, error: errorMessage(error) } }));
          },
        );
      });
    }
  }, [orgSlug, projectSlug, versions, viewed, details, live, attempt]);

  return {
    designs: designs.map(({ id, title }) => {
      const { files, revision } = shownOf(id);
      return {
        id,
        title,
        screens: files.filter(isScreen).map((file) => {
          const address = addresses[frameKey(id, file.path)];
          return { path: file.path, src: address?.src ?? null, error: address?.error ?? null, stamp: stampIn(revision, files, file) };
        }),
      };
    }),
    error: designs.map((design) => failed[design.id]).find(Boolean) ?? null,
    reload: () => {
      for (const id of Object.keys(failed)) askedDetails.current.delete(id);
      setAttempt((n) => n + 1);
    },
    retry: (key) => {
      askedAddresses.current.delete(key);
      setAddresses(({ [key]: _cleared, ...rest }) => rest);
      setAttempt((n) => n + 1);
    },
  };
}
