import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { useSessionActions, type SessionRenameTarget } from './useSessionActions';

// Render the real action hook with externally held sidebar state. The stable row
// callback invokes the latest handler even when its form still belongs to an older row.
function fixture(saved: Promise<void> = Promise.resolve()) {
  const writes: [string, string][] = [];
  const updateSessionTitle = (id: string, title: string) => {
    writes.push([id, title]);
    return saved;
  };
  let edit: SessionRenameTarget | null = null;
  const noop = () => {};
  function render() {
    let actions!: ReturnType<typeof useSessionActions>;
    function Probe() {
      actions = useSessionActions({
        edit, setEdit: (next) => { edit = typeof next === 'function' ? next(edit) : next; }, updateSessionTitle,
        mobileVariant: false, allowReselect: false, isSessionSearchOpen: false, sessionSearchQuery: '',
        setSessionSearchQuery: noop, setIsSessionSearchOpen: noop, setActiveMainTab: noop,
        setSessionSwitcherOpen: noop, setCurrentSession: noop, shareSession: async () => null,
        unshareSession: async () => null, deleteSession: async () => false, unarchiveSession: async () => false,
        deleteSessions: async () => ({ deletedIds: [], failedIds: [] }), childrenMap: new Map(),
        showDeletionDialog: false, setDeleteSessionConfirm: noop, deleteSessionConfirm: null,
      });
      return null;
    }
    renderToStaticMarkup(<Probe />);
    return actions;
  }
  return { render, writes, current: () => edit };
}

describe('sidebar rename ownership', () => {
  test('a stale row cannot submit its title to the current editor or dismiss it', async () => {
    const f = fixture();
    f.render().handleStartEdit('a', 'Alpha');
    f.render().handleStartEdit('b', 'Beta');
    const actions = f.render();
    await actions.handleSaveEdit('a', 'Alpha draft');
    actions.handleCancelEdit('a');
    expect(f.current()).toEqual({ id: 'b', title: 'Beta' });
    expect(f.writes).toEqual([]);
    await actions.handleSaveEdit('b', 'Beta');
    expect(f.writes).toEqual([]);
    expect(f.current()).toBeNull();
  });

  for (const nextId of ['b', 'a']) {
    test(`save completion leaves a newer editor on ${nextId} alone`, async () => {
      let release!: () => void;
      const f = fixture(new Promise<void>((resolve) => { release = resolve; }));
      f.render().handleStartEdit('a', 'Alpha');
      const saving = f.render().handleSaveEdit('a', ' New Alpha ');
      f.render().handleStartEdit(nextId, 'New edit');
      release();
      await saving;
      expect(f.writes).toEqual([['a', 'New Alpha']]);
      expect(f.current()).toEqual({ id: nextId, title: 'New edit' });
    });
  }
});
