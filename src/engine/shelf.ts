// Where loaded video waits until it is needed. It goes to a file on the disk, so that hours
// of it take next to no memory. Only what was touched last is kept in memory as well.
import {EMPTY} from './media/bytes.ts';

/** A place on the shelf. */
export interface Slot {
  file: Book | null;
  at: number;
  size: number;
}

/** One file, and which stretches in it can be used again. */
interface Book {
  name: string;
  handle: FileSystemFileHandle;
  access: FileSystemSyncAccessHandle | null;
  end: number;
  free: {at: number; size: number}[];
}

const FOLDER = 'ahead';
const MB = 1048576;
/** Never fill the disk to the brim. */
const SPARE = 2048 * MB;
/** How long a file stays for the browser to finish saving from it. */
const SAVING = 3 * 3600_000;

export class Shelf {
  /** Bytes on the shelf, and how many there may be. */
  used = 0;
  limit = 0;
  private hot = new Map<Slot, Uint8Array>();
  private hotBytes = 0;
  private folder: FileSystemDirectoryHandle | null = null;
  private book: Book | null = null;
  private sealed: Book[] = [];

  /**
   * @param wanted how many bytes the user allows
   * @param hotLimit how much to keep in memory too
   * @param memoryLimit how much to keep in memory if there can be no file
   */
  constructor(private wanted: number, private readonly hotLimit: number, private readonly memoryLimit: number) {
    this.limit = Math.min(wanted, memoryLimit);
  }

  get isOnDisk(): boolean {
    return !!this.book;
  }

  /** Until this is done, everything stays in memory. In a private window it always does. */
  async open(): Promise<void> {
    try {
      const root = await navigator.storage.getDirectory();
      this.folder = await root.getDirectoryHandle(FOLDER, {create: true});
      await this.sweep();
      this.book = await this.newBook();
      await this.allow(this.wanted);
    } catch (e) {
      console.info('ReelAhead: no file to buffer in, using memory instead:', (e as Error).message);
      this.book = null;
    }
  }

  /** Changes how many bytes there may be. There is never more than the disk has room for. */
  async allow(bytes: number): Promise<void> {
    this.wanted = bytes;
    if (!this.book) {
      this.limit = Math.min(bytes, this.memoryLimit);
      return;
    }
    const {quota = 0, usage = 0} = await navigator.storage.estimate();
    this.limit = Math.min(bytes, Math.max(quota - usage - SPARE + this.used, this.memoryLimit));
  }

  /** Removes what players left behind that were closed. One in use can't be removed. */
  private async sweep(): Promise<void> {
    const {folder} = this;
    if (!folder) return;
    const names: string[] = [];
    for await (const name of folder.keys()) names.push(name);
    const kept = new Set<string>();
    for (const name of names) {
      const [, since, what] = /^keep (\d+) (.+)$/.exec(name) || [];
      if (what && Date.now() - Number(since) < SAVING) kept.add(name).add(what);
    }
    await Promise.all(names.map((name) => kept.has(name) || folder.removeEntry(name).catch(() => {})));
  }

  private async newBook(isRetry = false): Promise<Book> {
    const name = crypto.randomUUID();
    const handle = await this.folder!.getFileHandle(name, {create: true});
    try {
      return {name, handle, access: await handle.createSyncAccessHandle(), end: 0, free: []};
    } catch (e) {
      // Another player that is just starting may have swept it away.
      if (isRetry) throw e;
      return this.newBook(true);
    }
  }

  put(data: Uint8Array): Slot {
    const slot: Slot = {file: null, at: 0, size: data.length};
    const {book} = this;
    if (book?.access) {
      const at = this.place(book, data.length);
      try {
        for (let done = 0; done < data.length;) done += book.access.write(data.subarray(done), {at: at + done});
        slot.file = book;
        slot.at = at;
      } catch (e) {
        // The disk is full. What is there stays, and no more is loaded than fits.
        console.info('ReelAhead: the disk took no more:', (e as Error).message);
        this.giveBack(book, at, data.length);
        this.limit = Math.max(this.memoryLimit, Math.min(this.limit, this.used));
      }
    }
    this.used += data.length;
    this.warm(slot, data);
    return slot;
  }

  /** The first gap that is big enough, or the end. */
  private place(book: Book, size: number): number {
    for (let i = 0; i < book.free.length; i++) {
      const gap = book.free[i];
      if (gap.size < size) continue;
      const {at} = gap;
      gap.at += size;
      gap.size -= size;
      if (!gap.size) book.free.splice(i, 1);
      return at;
    }
    const at = book.end;
    book.end += size;
    return at;
  }

  private giveBack(book: Book, at: number, size: number): void {
    const {free} = book;
    let i = free.findIndex((gap) => gap.at > at);
    if (i < 0) i = free.length;
    free.splice(i, 0, {at, size});
    if (i + 1 < free.length && free[i].at + free[i].size === free[i + 1].at) {
      free[i].size += free[i + 1].size;
      free.splice(i + 1, 1);
    }
    if (i > 0 && free[i - 1].at + free[i - 1].size === free[i].at) {
      free[i - 1].size += free[i].size;
      free.splice(i, 1);
    }
    const last = free.at(-1);
    if (last && last.at + last.size === book.end) {
      book.end = last.at;
      free.pop();
    }
  }

  private warm(slot: Slot, data: Uint8Array): void {
    this.hot.set(slot, data);
    this.hotBytes += data.length;
    for (const [old, bytes] of this.hot) {
      if (this.hotBytes <= this.hotLimit) break;
      // What is only in memory has to stay there.
      if (!old.file || old === slot) continue;
      this.hot.delete(old);
      this.hotBytes -= bytes.length;
    }
  }

  get(slot: Slot): Uint8Array {
    const known = this.hot.get(slot);
    if (known) {
      this.hot.delete(slot);
      this.hot.set(slot, known);
      return known;
    }
    if (!slot.file?.access) return EMPTY;
    const data = new Uint8Array(slot.size);
    slot.file.access.read(data, {at: slot.at});
    this.warm(slot, data);
    return data;
  }

  /** Reads a stretch without keeping it in memory. */
  peek(slot: Slot, from: number, to: number): Uint8Array {
    const known = this.hot.get(slot);
    if (known) return known.subarray(from, to);
    const data = new Uint8Array(to - from);
    slot.file?.access?.read(data, {at: slot.at + from});
    return data;
  }

  drop(slot: Slot): void {
    const known = this.hot.get(slot);
    if (known) {
      this.hot.delete(slot);
      this.hotBytes -= known.length;
    }
    this.used -= slot.size;
    if (slot.file?.access && !this.sealed.includes(slot.file)) this.giveBack(slot.file, slot.at, slot.size);
  }

  /**
   * For saving: gives stretches of what is on the shelf as one blob, without loading it.
   * A blob breaks when its file changes, so from then on new things go to another file.
   */
  async seal(): Promise<(slot: Slot, from: number, to: number) => BlobPart> {
    const files = new Map<Book, File>();
    if (this.book) {
      this.book.access!.flush();
      await this.folder!.getFileHandle(`keep ${Date.now()} ${this.book.name}`, {create: true});
      this.sealed.push(this.book);
      this.book = await this.newBook();
    }
    for (const book of this.sealed) files.set(book, await book.handle.getFile());
    return (slot, from, to) => {
      const file = slot.file && files.get(slot.file);
      return file ? file.slice(slot.at + from, slot.at + to) : this.get(slot).slice(from, to);
    };
  }

  async close(): Promise<void> {
    const {book} = this;
    this.book = null;
    this.hot.clear();
    for (const one of [...this.sealed, book]) {
      one?.access?.close();
      if (one) one.access = null;
    }
    // The browser may still be saving from the sealed ones. They go with a later sweep.
    if (book) await this.folder?.removeEntry(book.name).catch(() => {});
  }
}
