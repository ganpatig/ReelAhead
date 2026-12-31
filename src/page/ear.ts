// Runs in YouTube's own pages, but only as long as it may be needed. Some ad blockers look
// through what YouTube's player sends. For that they make copies, and what is in a copy the
// browser doesn't tell the background. So this writes it down before anybody has copied it.

/** What the player has said to its server. */
export interface Said {
  url: string;
  body: Uint8Array;
  at: number;
}

const MOST = 8;
/** The background reads it by the same name. */
const NAME = Symbol.for('ReelAhead');
const here = window as unknown as Record<symbol, Said[] | undefined>;

function note(to: unknown, body: unknown): void {
  if (!(body instanceof Uint8Array) || !/^https:\/\/[\w.-]+\.googlevideo\.com\/videoplayback\?/.test(String(to))) return;
  const said = here[NAME]!;
  // The page may use the same memory for something else afterwards.
  said.push({url: String(to), body: body.slice(), at: Date.now()});
  if (said.length > MOST) said.shift();
}

if (!here[NAME]) {
  Object.defineProperty(here, NAME, {value: []});
  window.Request = new Proxy(Request, {
    construct(own, args, by) {
      try {
        note(args[0], args[1]?.body);
      } catch {
        // Whatever it is, the page gets its request.
      }
      return Reflect.construct(own, args, by) as Request;
    },
  });
}
