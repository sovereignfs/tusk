'use client';

import { useCallback } from 'react';
import { useToast } from '@sovereignfs/ui';
import { useContentKeys } from '../boards/content-keys';
import { NotOpened, containerFile, save } from './client';

/**
 * Exporting a board or a workspace (DESIGN.md §20.1, task 20.5): the server makes the file, sealed where the board is, and **it is opened here before it is
 * saved**, so that the file in a person's hands is plain. One that cannot be opened on this device yet is not saved, and the person is told.
 */
export function useContainerExport(): (scope: 'board' | 'workspace', id: string) => Promise<void> {
  const { ringOf, fromRecord } = useContentKeys();
  const toast = useToast();
  return useCallback(
    async (scope, id) => {
      try {
        save(await containerFile(scope, id, { ringOf, fromRecord }));
      } catch (error) {
        toast.show({
          title:
            error instanceof NotOpened
              ? 'Some of it could not be opened on this device yet, so nothing was saved.'
              : 'That needs a connection. Nothing was saved.',
          category: 'warning',
        });
      }
    },
    [fromRecord, ringOf, toast],
  );
}
