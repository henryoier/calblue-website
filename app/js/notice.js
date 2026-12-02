// The status line and the error box of a session screen.
//
// On a phone a person sees a small part of a long page. The stylesheet shows a message as a bar
// at the bottom edge of the screen, so it is seen wherever the page is scrolled to, and this
// module moves keyboard focus to it without moving the page.
// No imports: the command-line test runner loads this file on its own.

/** How long a confirmation stays, in milliseconds. What happened is also on the page itself. */
export const NOTICE_MS = 8000;

/**
 * `status` is the element for results and progress, `failure` the one for problems.
 * say(message, error, focus): show a message; "" clears. With `focus`, keyboard focus moves to it.
 * A confirmation shown with `focus` leaves after NOTICE_MS. A problem stays until the next
 * message. A tap on either dismisses it.
 */
export function createNotice(status, failure, { later = (run, ms) => setTimeout(run, ms),
  cancel = (id) => clearTimeout(id) } = {}) {
  let pending = null;
  let disposed = false;
  function stop() {
    if (pending !== null) { cancel(pending); pending = null; }
  }
  function say(message = "", error = false, focus = false) {
    if (disposed) return;
    stop();
    status.textContent = error ? "" : message;
    failure.textContent = error ? message : "";
    failure.hidden = !error;
    if (!focus || !message) return;
    (error ? failure : status).focus({ preventScroll: true });
    if (!error) {
      // What this call put on the page. The element is not asked for its words: the language
      // switch rewrites them in place, and the confirmation must still leave.
      const shown = status.firstChild;
      const id = later(() => {
        if (pending === id) pending = null;
        if (!disposed && shown && status.firstChild === shown && status.childNodes.length === 1) status.textContent = "";
      }, NOTICE_MS);
      pending = id;
    }
  }
  const dismiss = () => say("");
  status.addEventListener("click", dismiss);
  failure.addEventListener("click", dismiss);
  return {
    say,
    dispose() {
      stop();
      disposed = true;
      status.removeEventListener("click", dismiss);
      failure.removeEventListener("click", dismiss);
    },
  };
}
