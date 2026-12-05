// Search while the person types, with no button to press.
//
// typedSearch(root, selector, run) listens on `root` for typing in the field that matches
// `selector`, and calls run(text, field) a short moment after the last change: one search for a
// burst of keys, not one for each key. The field itself is never touched, so it keeps its text,
// its caret and the keyboard.
//
// The search also runs while an input method is composing. A phone's keyboard composes every
// word, Latin ones too, and waiting for the composition to end would mean waiting for a space.
// For Chinese typed as pinyin this searches for the letters first, and for the character once it
// is chosen.
//
// Listening on `root` lets a screen draw the field again without listening again.
// Returns { cancel, dispose }: cancel drops a search that is waiting; dispose also stops listening.

/** How long after the last key a search is sent, in milliseconds. */
export const TYPED_SEARCH_MS = 300;

export function typedSearch(root, selector, run, { delay = TYPED_SEARCH_MS,
  later = (task, ms) => setTimeout(task, ms), cancelLater = (id) => clearTimeout(id) } = {}) {
  let waiting = null;
  let disposed = false;
  function cancel() {
    if (waiting !== null) { cancelLater(waiting.id); waiting = null; }
  }
  function typed(event) {
    const field = event.target;
    if (disposed || typeof field?.matches !== "function" || !field.matches(selector)) return;
    cancel();
    const mine = { id: null };
    waiting = mine;
    mine.id = later(() => {
      if (waiting !== mine) return;
      waiting = null;
      // A field the screen has drawn again since then is gone, and what was typed into it with it.
      if (!disposed && field.isConnected) run(field.value, field);
    }, delay);
  }
  root.addEventListener("input", typed);
  root.addEventListener("compositionend", typed);
  return {
    cancel,
    dispose() {
      disposed = true;
      cancel();
      root.removeEventListener("input", typed);
      root.removeEventListener("compositionend", typed);
    },
  };
}
