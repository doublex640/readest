// LOCAL CUSTOMIZATION (not upstream): the full player's open state, and the
// in-sheet view it was showing, live in TTSControl's component state. The
// offline-audio paywall sends a signed-out reader to /auth and a free one to
// /user, both of which unmount the reader route; coming back — by the back
// button or after signing in — used to land on the bare reading page even
// though the read-aloud session never stopped.
//
// The player marks the book right before it sends the user away, and the
// returning reader consumes that mark once, on its next mount: with a live
// session the sheet reopens on the lyrics, and with a session that ended while
// the user was away the mark is dropped along with that mount.
//
// Module state on purpose, not storage: the mark must not outlive the trip, so
// a later reading session can never have the player pop open by surprise. A
// WebView reload that loses it only falls back to the previous behavior.
const pending = new Set<string>();

/** Remember that this book's player was open when the reader left the route. */
export const markTTSPlayerResume = (bookHash: string) => {
  pending.add(bookHash);
};

/** Whether this book's player is waiting to be reopened. Read-only. */
export const hasTTSPlayerResume = (bookHash: string): boolean => pending.has(bookHash);

/**
 * Take, and clear, the mark for this book. A mark for another book is left
 * alone: two panes can each be on their way to a sign-in.
 */
export const consumeTTSPlayerResume = (bookHash: string): boolean => pending.delete(bookHash);
