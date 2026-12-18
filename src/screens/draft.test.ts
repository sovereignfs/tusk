import { describe, expect, it } from 'vitest';
import { draftOf, nextDraft, type Draft, type DraftEvent } from './draft';

const run = (start: string, events: DraftEvent[]): Draft =>
  events.reduce(nextDraft, draftOf(start));

describe('a card field while it is edited', () => {
  it('keeps what was typed after it is left, until the store has it, and going back in finds it', () => {
    const left = run('two', [
      { kind: 'focus' },
      { kind: 'type', text: 'two, edited' },
      { kind: 'blur', saved: true, stored: 'two' },
      // The store has not caught up: the old value is still what it says.
      { kind: 'stored', value: 'two' },
    ]);
    expect(left.text).toBe('two, edited');
    const back = nextDraft(left, { kind: 'focus' });
    expect(back.text).toBe('two, edited');
    expect(nextDraft(back, { kind: 'stored', value: 'two, edited' }).text).toBe('two, edited');
  });

  it('follows the store once the save is there, and a change from another device after it', () => {
    const saved = run('two', [
      { kind: 'focus' },
      { kind: 'type', text: 'two, edited' },
      { kind: 'blur', saved: true, stored: 'two' },
      { kind: 'stored', value: 'two, edited' },
    ]);
    expect(saved).toEqual({ text: 'two, edited', editing: false });
    expect(nextDraft(saved, { kind: 'stored', value: 'from the phone' }).text).toBe(
      'from the phone',
    );
  });

  it('never replaces what is being typed, and shows what is stored when nothing was written', () => {
    const typing = run('two', [
      { kind: 'focus' },
      { kind: 'type', text: 'half' },
      { kind: 'stored', value: 'from the phone' },
    ]);
    expect(typing.text).toBe('half');
    expect(nextDraft(typing, { kind: 'blur', saved: false, stored: 'from the phone' })).toEqual({
      text: 'from the phone',
      editing: false,
    });
  });

  it('takes another device’s change that lands while a save is on its way', () => {
    const left = run('two', [
      { kind: 'focus' },
      { kind: 'type', text: 'mine' },
      { kind: 'blur', saved: true, stored: 'two' },
      { kind: 'stored', value: 'theirs' },
    ]);
    expect(left).toEqual({ text: 'theirs', editing: false });
  });
});
