'use client';

import {
  type CollisionDetection,
  DndContext,
  DragOverlay,
  type DragEndEvent,
  type DragStartEvent,
  closestCenter,
  closestCorners,
} from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';
import { BoardContext, BoardPeopleContext } from '../boards/context';
import { filterCards } from '../boards/filter';
import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  cardPositionFor,
  cardsIn,
  endPosition,
  positionFor,
  topPosition,
} from '../boards/board-optimistic';
import { boardFailureMessage, useBoard } from '../boards/store';
import { HORIZONTAL_AUTOSCROLL, spokenDrag, useDragClickGuard, useReorderSensors } from '../ui/dnd';
import {
  Alert,
  Avatar,
  Button,
  ConfirmDialog,
  Dialog,
  Menu,
  EmptyState,
  Icon,
  Input,
  useToast,
} from '@sovereignfs/ui';
import {
  type ArchivedCard,
  type BoardPeople,
  type BoardView,
  type CardTile,
  type Op,
  WORKSPACE_LIMITS,
} from '../workspaces/format';
import { TileBody } from './CardTileView';
import { BoardSettingsDialog, DeleteBoardDialog } from './BoardSettings';
import { ShareDialog } from './ShareDialog';
import { ActivityList } from './ActivityList';
import { ListColumn } from './ListColumn';
import { BOARD_ACTION, COLUMN_ADD_CARD } from './footer-actions';
import { listOnScreen, useColumnAddress } from './useColumnAddress';
import styles from './BoardScreen.module.css';
import { useOpen } from '../boards/content-keys';
import { useContainerExport } from '../portability/useContainerExport';

/**
 * A board (DESIGN.md §14, §17.5): its header, a thin band of its colour, and its lists side by side, scrolling sideways. The board is **read by the
 * server before the page is sent**, so one that is not the person's is a 404 and never reaches here; what is held here is `useBoard`'s, which shows each
 * change at once and sends it. Only a member of the board changes it (§7.2): for anyone else there is no way to add, drag or configure, and the server
 * would refuse it as well. Cards arrive with task 18.1.
 */
/** A list is dragged among lists, and a card among the cards and the empty places of every list: what each may land on is decided by what it is. */
const collisions: CollisionDetection = (args) => {
  const kind = args.active.data.current?.type;
  const containers = args.droppableContainers.filter((each) =>
    kind === 'list'
      ? each.data.current?.type === 'list'
      : each.data.current?.type === 'card' || each.data.current?.type === 'column',
  );
  return kind === 'list'
    ? closestCenter({ ...args, droppableContainers: containers })
    : closestCorners({ ...args, droppableContainers: containers });
};

export function BoardScreen({
  initial,
  children,
}: {
  initial: BoardView;
  /** What the board's address shows over it: a card's dialog, when its address is the one open. */
  children?: ReactNode;
}) {
  const toast = useToast();
  const exportContainer = useContainerExport();
  const router = useRouter();
  const store = useBoard(initial, (reason) =>
    toast.show({ title: boardFailureMessage(reason), category: 'warning' }),
  );
  const { view, editable, offline } = store;
  const sensors = useReorderSensors();
  const guard = useDragClickGuard();
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [dragging, setDragging] = useState<CardTile | null>(null);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  // A column's address, where the lists snap one at a time (a phone): see `useColumnAddress`.
  useColumnAddress(columns, view.lists.length);
  // What the phone's footer asks of the board (DESIGN.md §18): a new list opens the field that makes one, and a new card opens the field of the list on screen.
  useEffect(() => {
    const onAction = (event: Event) => {
      const action = (event as CustomEvent<{ action: string }>).detail?.action;
      if (action === 'board-new-list') {
        setAdding(true);
        columns.current?.scrollTo({ left: columns.current.scrollWidth, behavior: 'smooth' });
      } else if (action === 'board-new-card') {
        const listId = listOnScreen(columns.current);
        if (listId) window.dispatchEvent(new CustomEvent(COLUMN_ADD_CARD, { detail: { listId } }));
      }
    };
    window.addEventListener(BOARD_ACTION, onAction);
    return () => window.removeEventListener(BOARD_ACTION, onAction);
  }, []);
  const [dialog, setDialog] = useState<'settings' | 'delete' | 'share' | 'activity' | null>(null);
  const [people, setPeople] = useState<BoardPeople | null>(null);
  const boardId = view.board.id;
  const version = view.board.version;
  // `/` goes to the search field, `n` to a new card and `j` and `k` between cards: the page's keys (`src/keys`), which find this by its mark.
  // The board's people: for the avatars in its header and its Share dialog, read again when the board's version moves (someone was added or left).
  const readPeople = useCallback(async () => {
    try {
      const reply = await fetch(`/api/boards/${boardId}/people`, { cache: 'no-store' });
      if (reply.ok) setPeople((await reply.json()) as BoardPeople);
    } catch {
      // Offline: the people that were read stay.
    }
  }, [boardId]);
  useEffect(() => {
    void readPeople();
  }, [readPeople, version]);
  const addForm = useRef<HTMLFormElement>(null);
  // The field is put in front of the person who asked for it.
  useEffect(() => {
    if (adding) addForm.current?.querySelector('input')?.focus();
  }, [adding]);

  if (store.gone) {
    return (
      <div className={styles.page}>
        <EmptyState
          heading="That board is not here any more"
          description="It was deleted, or it is not one you can see now."
          action={<Link href={`/w/${view.workspace.id}`}>Back to the workspace</Link>}
        />
      </div>
    );
  }

  function addList(event: FormEvent) {
    event.preventDefault();
    const next = name.trim();
    if (next === '') return;
    void store.perform({
      op: 'list.create',
      id: crypto.randomUUID(),
      boardId: view.board.id,
      name: next,
      position: endPosition(view.lists),
    });
    setName('');
    setAdding(false);
  }

  // What a drag says aloud: a list or a card by its name and where it is, never by its id.
  const spoken = spokenDrag((id) => {
    const list = view.lists.findIndex((each) => each.id === id);
    if (list >= 0)
      return {
        noun: 'list',
        name: view.lists[list]?.name ?? '',
        position: list + 1,
        total: view.lists.length,
      };
    const card = view.cards.find((each) => each.id === id);
    if (!card) return undefined;
    const there = cardsIn(view.cards, card.listId);
    return {
      noun: 'card',
      name: card.title,
      position: there.findIndex((each) => each.id === id) + 1,
      total: there.length,
      inside: view.lists.find((each) => each.id === card.listId)?.name ?? '',
    };
  });

  function onDragStart(event: DragStartEvent) {
    guard.begin();
    if (event.active.data.current?.type === 'card')
      setDragging(view.cards.find((each) => each.id === event.active.id) ?? null);
  }

  function onDragEnd(event: DragEndEvent) {
    guard.end();
    setDragging(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    if (active.data.current?.type === 'card') {
      const id = String(active.id);
      // On a card: it takes that card's place in that card's list. On the empty part of a list: it goes to the end.
      const target = over.data.current as { type: string; listId: string } | undefined;
      if (!target) return;
      const there = cardsIn(view.cards, target.listId);
      const index =
        target.type === 'card' ? there.findIndex((each) => each.id === over.id) : there.length;
      if (index < 0) return;
      const moving = view.cards.find((each) => each.id === id);
      if (!moving) return;
      const position = cardPositionFor(view.cards, id, target.listId, index);
      if (target.listId === moving.listId && position === moving.position) return;
      void store.perform({ op: 'card.move', id, listId: target.listId, position });
      return;
    }
    const to = view.lists.findIndex((each) => each.id === over.id);
    if (to < 0) return;
    // The list lands where the one it was dropped on was; one row is written.
    void store.perform({
      op: 'list.move',
      id: String(active.id),
      position: positionFor(view.lists, String(active.id), to),
    });
  }

  // What is shown: the filter, in the browser, over the cards the board has loaded. Dragging is off while it is on, since a card moved among the few shown would
  // land among the many hidden.
  const filtered = filterCards(view.cards, query, view.labels, people?.members ?? []);
  const filtering = query.trim() !== '';
  const hidden = filtered.hidden;
  const full = view.lists.length >= WORKSPACE_LIMITS.listsPerBoard;
  return (
    <BoardContext.Provider value={store}>
      <BoardPeopleContext.Provider value={people}>
        <div className={styles.page}>
          <header className={styles.header}>
            <h1 className={styles.title}>{view.board.name}</h1>
            <div className={styles.search}>
              <div className={styles.searchField}>
                <Icon name="search" className={styles.searchIcon} aria-hidden />
                <Input
                  ref={search}
                  type="search"
                  aria-label="Search cards"
                  data-shortcut="search"
                  placeholder="Search cards…"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setQuery('');
                      event.currentTarget.blur();
                    }
                  }}
                />
              </div>
              {filtering && hidden > 0 ? (
                <span className={styles.muted} role="status">
                  {hidden} {hidden === 1 ? 'card is' : 'cards are'} hidden
                </span>
              ) : null}
            </div>
            <div className={styles.tools}>
              {view.board.archived ? (
                <span className={styles.badge}>Archived</span>
              ) : !view.can.edit ? (
                <span className={styles.badge}>Viewing</span>
              ) : null}
              {/* Who is on the board, drawn and not a control: the Share button beside it says how many, and opens them. */}
              <span className={styles.avatars} aria-hidden>
                {(people?.members ?? []).slice(0, 4).map((person) => (
                  <Avatar key={person.accountId} name={person.name} size="sm" />
                ))}
                {people && people.members.length > 4 ? (
                  <span className={styles.badge}>+{people.members.length - 4}</span>
                ) : null}
              </span>
              <Button
                variant="secondary"
                aria-label={`Share board, ${people?.members.length ?? 0} people`}
                onClick={() => setDialog('share')}
              >
                <Icon name="user-plus" aria-hidden /> Share
              </Button>
              {view.can.join ? (
                <Button
                  size="sm"
                  onClick={() => void store.perform({ op: 'board.join', id: view.board.id })}
                >
                  Join board
                </Button>
              ) : null}
              <Menu
                aria-label="Board menu"
                open={menuOpen}
                onClose={() => setMenuOpen(false)}
                align="right"
                width={220}
                trigger={
                  <button
                    type="button"
                    className={styles.iconButton}
                    aria-label="Board menu"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((was) => !was)}
                  >
                    <Icon name="ellipsis-vertical" aria-hidden />
                  </button>
                }
                items={[
                  ...(view.can.admin && !view.board.archived
                    ? [
                        {
                          label: 'Settings',
                          icon: 'settings' as const,
                          onSelect: () => setDialog('settings'),
                        },
                      ]
                    : []),
                  {
                    label: 'Activity',
                    icon: 'activity' as const,
                    onSelect: () => setDialog('activity'),
                  },
                  {
                    label: 'Archived cards',
                    icon: 'archive' as const,
                    onSelect: () => setArchivedOpen(true),
                  },
                  {
                    label: 'Export',
                    icon: 'download' as const,
                    // The server makes the file (DESIGN.md §20.1); a sealed board's is opened here before it is saved (task 20.5).
                    onSelect: () => void exportContainer('board', view.board.id),
                  },
                  ...(view.can.admin
                    ? [
                        { type: 'separator' as const },
                        view.board.archived
                          ? {
                              label: 'Restore board',
                              icon: 'archive-restore' as const,
                              onSelect: () =>
                                void store.perform({ op: 'board.restore', id: view.board.id }),
                            }
                          : {
                              label: 'Archive board',
                              icon: 'archive' as const,
                              onSelect: () =>
                                void store.perform({ op: 'board.archive', id: view.board.id }),
                            },
                        {
                          label: 'Delete board',
                          icon: 'trash-2' as const,
                          destructive: true,
                          onSelect: () => setDialog('delete'),
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          </header>
          {view.board.archived ? (
            <div className={styles.notice}>
              <Alert variant="info">
                This board is archived and read-only for everyone.
                {view.can.admin ? (
                  <>
                    {' '}
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void store.perform({ op: 'board.restore', id: view.board.id })}
                    >
                      Restore board
                    </Button>
                  </>
                ) : null}
              </Alert>
            </div>
          ) : null}
          {dialog === 'settings' ? (
            <BoardSettingsDialog board={view.board} store={store} onClose={() => setDialog(null)} />
          ) : null}
          {dialog === 'share' ? (
            <ShareDialog
              board={view.board}
              workspaceId={view.workspace.id}
              people={people}
              admin={view.can.admin}
              store={store}
              refresh={readPeople}
              onClose={() => setDialog(null)}
            />
          ) : null}
          {dialog === 'activity' ? (
            <Dialog
              open
              onClose={() => setDialog(null)}
              aria-label="Board activity"
              title="Activity"
              size="md"
            >
              <div className={styles.dialog}>
                <ActivityList url={`/api/boards/${view.board.id}/activity`} />
              </div>
            </Dialog>
          ) : null}
          {dialog === 'delete' ? (
            <DeleteBoardDialog
              board={view.board}
              workspaceId={view.workspace.id}
              store={store}
              onClose={() => setDialog(null)}
            />
          ) : null}
          {offline ? (
            <div className={styles.notice}>
              <Alert variant="warning">
                This board needs a connection. It is as it was when it was last read, and cannot be
                changed until you are back online.
              </Alert>
            </div>
          ) : null}
          <DndContext
            id={`board-${view.board.id}`}
            accessibility={spoken}
            sensors={sensors}
            autoScroll={HORIZONTAL_AUTOSCROLL}
            collisionDetection={collisions}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onDragCancel={() => {
              guard.end();
              setDragging(null);
            }}
          >
            <SortableContext
              items={view.lists.map((each) => each.id)}
              strategy={horizontalListSortingStrategy}
            >
              <div
                ref={columns}
                className={styles.columns}
                // The board's colour, as a tint behind the lists: no text is set on it, since the lists and the cards are surfaces of their own (DESIGN.md §17.5).
                style={{
                  background: `color-mix(in srgb, ${view.board.color} 22%, var(--sv-color-surface))`,
                }}
              >
                {view.lists.map((list, index) => (
                  <ListColumn
                    key={list.id}
                    list={list}
                    cards={cardsIn(filtered.shown, list.id)}
                    labels={view.labels}
                    index={index}
                    count={view.lists.length}
                    editable={editable}
                    filtering={filtering}
                    onRename={(next) =>
                      void store.perform({ op: 'list.rename', id: list.id, name: next })
                    }
                    onMove={(to) =>
                      void store.perform({
                        op: 'list.move',
                        id: list.id,
                        position: positionFor(view.lists, list.id, to),
                      })
                    }
                    onDelete={() => void store.perform({ op: 'list.delete', id: list.id })}
                    onAddCard={(title) =>
                      void store.perform({
                        op: 'card.create',
                        id: crypto.randomUUID(),
                        listId: list.id,
                        title,
                        position: topPosition(view.cards, list.id),
                      })
                    }
                    onArchiveCard={(card) =>
                      void store.perform({ op: 'card.archive', id: card.id })
                    }
                    onCloneCard={(card) =>
                      void store.perform({
                        op: 'card.clone',
                        id: card.id,
                        newId: crypto.randomUUID(),
                      })
                    }
                    onOpenCard={(card) => router.push(`/b/${view.board.id}/c/${card.id}`)}
                  />
                ))}
                {editable ? (
                  <div className={styles.add}>
                    {adding ? (
                      <form ref={addForm} onSubmit={addList} className={styles.addForm}>
                        <Input
                          aria-label="Name of the new list"
                          value={name}
                          maxLength={WORKSPACE_LIMITS.nameChars}
                          placeholder="Name of the list"
                          onChange={(event) => setName(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Escape') {
                              setAdding(false);
                              setName('');
                            }
                          }}
                        />
                        <div className={styles.actions}>
                          <Button type="submit" disabled={name.trim() === ''}>
                            Add list
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => {
                              setAdding(false);
                              setName('');
                            }}
                          >
                            Cancel
                          </Button>
                        </div>
                      </form>
                    ) : (
                      <Button
                        variant="secondary"
                        disabled={full}
                        title={full ? 'A board can hold 100 lists.' : undefined}
                        onClick={() => setAdding(true)}
                      >
                        <Icon name="plus" aria-hidden /> Add a list
                      </Button>
                    )}
                  </div>
                ) : null}
              </div>
            </SortableContext>
            <DragOverlay>
              {dragging ? (
                <div className={`${styles.card} ${styles.overlay}`}>
                  <TileBody card={dragging} labels={view.labels} />
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
          {archivedOpen ? (
            <ArchivedDialog
              boardId={view.board.id}
              lists={view.lists}
              editable={editable}
              onClose={() => setArchivedOpen(false)}
              perform={store.perform}
            />
          ) : null}
          {children}
        </div>
      </BoardPeopleContext.Provider>
    </BoardContext.Provider>
  );
}

/** The board's archived cards (DESIGN.md §15.8), fetched when asked for, with Restore and Delete for someone who may change the board. */
function ArchivedDialog({
  boardId,
  lists,
  editable,
  onClose,
  perform,
}: {
  boardId: string;
  lists: BoardView['lists'];
  editable: boolean;
  onClose: () => void;
  perform: (op: Op) => Promise<boolean>;
}) {
  const [cards, setCards] = useState<readonly ArchivedCard[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [deleting, setDeleting] = useState<ArchivedCard | null>(null);
  const open = useOpen();

  const read = useCallback(async () => {
    try {
      const reply = await fetch(`/api/boards/${boardId}/archived`, { cache: 'no-store' });
      if (!reply.ok) return setFailed(true);
      setCards((await open((await reply.json()) as { cards: ArchivedCard[] })).cards);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [boardId, open]);
  useEffect(() => {
    void read();
  }, [read]);

  async function act(op: Op) {
    await perform(op);
    await read();
  }

  return (
    <Dialog open onClose={onClose} aria-label="Archived cards" title="Archived cards" size="md">
      <div className={styles.dialog}>
        {failed ? <Alert variant="warning">This needs a connection.</Alert> : null}
        {cards === null && !failed ? <p>Reading the archived cards…</p> : null}
        {cards?.length === 0 ? <p>Nothing is archived on this board.</p> : null}
        <ul className={styles.archivedList}>
          {(cards ?? []).map((card) => (
            <li key={card.id} className={styles.archivedRow}>
              <span className={styles.archivedTitle}>
                {card.title}
                <span className={styles.badge}>
                  {' '}
                  in {lists.find((each) => each.id === card.listId)?.name ?? 'a list'}
                </span>
              </span>
              {editable ? (
                <>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Restore ${card.title}`}
                    onClick={() => void act({ op: 'card.restore', id: card.id })}
                  >
                    Restore
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    aria-label={`Delete ${card.title}`}
                    onClick={() => setDeleting(card)}
                  >
                    Delete
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      {deleting ? (
        <ConfirmDialog
          open
          onClose={() => setDeleting(null)}
          title="Delete this card for good?"
          message={
            <>
              <strong>{deleting.title}</strong> will be deleted with its checklist and comments. Its
              history stays. This cannot be undone.
            </>
          }
          confirmLabel="Delete card"
          destructive
          onConfirm={() => {
            const card = deleting;
            setDeleting(null);
            void act({ op: 'card.delete', id: card.id });
          }}
        />
      ) : null}
    </Dialog>
  );
}
