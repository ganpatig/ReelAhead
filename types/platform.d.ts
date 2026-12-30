// Parts of the web platform that TypeScript's own list lacks or only has for workers.

interface FileSystemSyncAccessHandle {
  read(into: ArrayBufferView, options?: {at?: number}): number;
  write(from: ArrayBufferView, options?: {at?: number}): number;
  truncate(size: number): void;
  getSize(): number;
  flush(): void;
  close(): void;
}
interface FileSystemFileHandle {
  createSyncAccessHandle(options?: {mode?: string}): Promise<FileSystemSyncAccessHandle>;
}
interface FileSystemDirectoryHandle {
  keys(): AsyncIterableIterator<string>;
}
interface MediaSource {
  /** Only inside a worker. */
  readonly handle: MediaProvider & Transferable;
}
interface Element {
  moveBefore?(node: Element, before: Node | null): void;
}
interface Document {
  /** Only in Chromium. */
  readonly featurePolicy?: {allowsFeature(name: string): boolean};
}
interface Navigator {
  readonly connection?: {readonly saveData?: boolean; readonly type?: string};
}
