'use client';

import { useEffect, useState } from 'react';
import { maskTree } from '../cipher/open-tree';
import { formatDue } from '../format-due';
import { readableOn } from '../ui/contrast';
import type { PublishedBoard, PublishedCard } from '../workspaces/published';
import { openPublished } from './open';
import styles from './Published.module.css';

/**
 * A published board as a page (DESIGN.md §14.6, RFC 0001 §5, task 20.5): the board, or one card of it at `?card=`, read-only, showing the work and no
 * people. Everything a person wrote is text. **A sealed board is opened here, in the visitor's browser**, with the secret after `#` in the address, which
 * no browser sends to a server: until then, and for an address without the right secret, its text is `WAITING`. A colour a person chose is checked to be
 * `#rrggbb` and drawn as a band, a bar or a chip, with its text by contrast.
 */
const HEX = /^#[0-9a-f]{6}$/;
const paint = (color: string) =>
  HEX.test(color) ? { background: color, color: readableOn(color) } : undefined;

// The reader's own zone is not known to the server that draws it first, so nothing is "today": a date is shown as it is written, with the year.
const TODAY = '1970-01-01';
const dueText = (card: PublishedCard): string =>
  card.dueDate ? formatDue(card.dueDate, card.dueTime, TODAY, 'en').text : '';

type Label = PublishedBoard['labels'][number];
const labelsOf = (board: PublishedBoard, card: PublishedCard): Label[] =>
  card.labels
    .map((id) => board.labels.find((each) => each.id === id))
    .filter((label): label is Label => label !== undefined);

export function PublishedPage({
  board: given,
  cardId,
}: {
  board: PublishedBoard;
  cardId: string | null;
}) {
  const sealed = given.keyring !== null;
  const [board, setBoard] = useState<PublishedBoard>(() => (sealed ? maskTree(given) : given));
  const [locked, setLocked] = useState(false);
  const [hash, setHash] = useState('');

  useEffect(() => {
    const fragment = window.location.hash;
    setHash(fragment);
    if (!sealed) return;
    let live = true;
    void openPublished(given, fragment).then((result) => {
      if (!live) return;
      setBoard(result.board);
      setLocked(!result.opened);
    });
    return () => {
      live = false;
    };
  }, [given, sealed]);

  const card = cardId
    ? board.lists
        .flatMap((list) => list.cards.map((each) => ({ list, card: each })))
        .find((each) => each.card.id === cardId)
    : undefined;

  useEffect(() => {
    document.title = card ? `${card.card.title} · ${board.name}` : board.name;
  }, [board.name, card]);

  return (
    <div className={styles.page}>
      <div className={styles.band} style={paint(board.color)} />
      <main className={styles.main}>
        {locked ? (
          <p className={styles.muted} role="status">
            This board is sealed, and this address does not have its key. Ask whoever gave it to you
            for the whole address.
          </p>
        ) : null}
        {card ? (
          <>
            <p>
              <a href={`?${hash}`}>← {board.name}</a>
            </p>
            <h1 className={styles.title}>{card.card.title}</h1>
            <p className={styles.muted}>
              in {card.list.name}
              {dueText(card.card) ? ` · due ${dueText(card.card)}` : ''}
            </p>
            {card.card.labels.length > 0 ? (
              <p>
                {labelsOf(board, card.card).map((label) => (
                  <span key={label.id} className={styles.chip} style={paint(label.color)}>
                    {label.name === '' ? ' ' : label.name}
                  </span>
                ))}
              </p>
            ) : null}
            {card.card.description ? <p className={styles.text}>{card.card.description}</p> : null}
            {card.card.checklist.length > 0 ? (
              <>
                <h2>Checklist</h2>
                <ul>
                  {card.card.checklist.map((item) => (
                    <li key={item.id} className={item.done ? styles.done : undefined}>
                      {item.done ? '✓ ' : ''}
                      {item.title}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </>
        ) : (
          <>
            <h1 className={styles.title}>{board.name}</h1>
            {board.description ? (
              <p className={`${styles.muted} ${styles.text}`}>{board.description}</p>
            ) : null}
            {board.archived ? <p className={styles.muted}>This board is archived.</p> : null}
            <div className={styles.columns}>
              {board.lists.map((list) => (
                <section key={list.id} className={styles.column} aria-label={list.name}>
                  <h2>{list.name}</h2>
                  {list.cards.map((each) => {
                    const done = each.checklist.filter((item) => item.done).length;
                    const meta = [
                      dueText(each),
                      each.checklist.length > 0 ? `${done}/${each.checklist.length}` : '',
                    ]
                      .filter((part) => part !== '')
                      .join(' · ');
                    const labels = labelsOf(board, each);
                    return (
                      <a key={each.id} className={styles.card} href={`?card=${each.id}${hash}`}>
                        {labels.length > 0 ? (
                          <div className={styles.bars}>
                            {labels.map((label) => (
                              <span
                                key={label.id}
                                className={styles.bar}
                                style={paint(label.color)}
                              />
                            ))}
                          </div>
                        ) : null}
                        <div>{each.title}</div>
                        {meta ? <div className={styles.muted}>{meta}</div> : null}
                      </a>
                    );
                  })}
                </section>
              ))}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
