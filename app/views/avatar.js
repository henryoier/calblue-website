// A round avatar: a picture of the player when there is one (their own, or the league's small
// photo of them), over two characters of the name on a colour (sessionAvatar). The characters are
// drawn by the stylesheet from data-initials and stay under the picture, so they show while it
// loads and when it cannot be loaded.
import { html } from "../js/dom.js";
import { sessionAvatar, sessionPhoto } from "../js/sessions.js";

/** `photo` is shown only when it is a picture a list may show (sessionPhoto). */
export function avatarTemplate(name, photo = null) {
  const avatar = sessionAvatar(name);
  const address = sessionPhoto(photo);
  return html`<span class="app-avatar app-avatar-${avatar.tone}" aria-hidden="true" data-initials="${avatar.text}">${
    address ? html`<img src="${address}" alt="" loading="lazy" decoding="async">` : null}</span>`;
}

/**
 * A photo that does not load is taken away, so that the characters under it show.
 * Returns the function that stops listening.
 */
export function avatarFallback(root) {
  const failed = (event) => {
    const image = event.target;
    if (image?.nodeName === "IMG" && image.parentNode?.classList?.contains("app-avatar")) image.remove();
  };
  root.addEventListener("error", failed, true);   // an image's error event does not bubble
  return () => root.removeEventListener("error", failed, true);
}
