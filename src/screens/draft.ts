/**
 * **What a text field of a card shows while it is edited** (the card's title and description), pure.
 *
 * The field shows what is stored, except while the person is typing in it, and **after a save, until the store has it**: a save is
 * sealed and written to the device in the background, and in that time the stored value is still the old one. Showing the old
 * one then is not only a flicker: whoever goes back into the field finds the old text, and the next save puts it back over the
 * new one.
 */
export interface Draft {
  /** What the field shows. */
  readonly text: string;
  /** The person is in the field: nothing stored replaces what they are typing. */
  readonly editing: boolean;
  /** The stored value when a save went out, while it still is: the field keeps its text until the stored value moves. */
  readonly waiting?: string;
}

export type DraftEvent =
  | { readonly kind: 'focus' }
  | { readonly kind: 'type'; readonly text: string }
  /** The field is left: `saved` says a change was written, and `stored` is the value the store had then. */
  | { readonly kind: 'blur'; readonly saved: boolean; readonly stored: string }
  /** The stored value, as it is now: from this device's save or another's. */
  | { readonly kind: 'stored'; readonly value: string };

export const draftOf = (stored: string): Draft => ({ text: stored, editing: false });

export function nextDraft(draft: Draft, event: DraftEvent): Draft {
  switch (event.kind) {
    case 'focus':
      return { ...draft, editing: true };
    case 'type':
      return { ...draft, text: event.text };
    case 'blur':
      // Nothing was written (the same text, or a title emptied): the field shows what is stored.
      return event.saved
        ? { text: draft.text, editing: false, waiting: event.stored }
        : { text: event.stored, editing: false };
    case 'stored': {
      const arrived = draft.waiting === undefined || event.value !== draft.waiting;
      if (draft.editing) return arrived ? { text: draft.text, editing: true } : draft;
      return arrived ? { text: event.value, editing: false } : draft;
    }
  }
}
