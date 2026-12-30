/** How a key is called here: "K", "Space", "Ctrl+ArrowLeft", ">". */
export function nameOfKey(e: {key: string; ctrl: boolean; alt: boolean; shift: boolean}): string {
  const isLetter = /^\p{L}$/u.test(e.key);
  const plain = e.key === ' ' ? 'Space' : isLetter ? e.key.toUpperCase() : e.key;
  // For signs, Shift is only how they are typed.
  return `${e.ctrl ? 'Ctrl+' : ''}${e.alt ? 'Alt+' : ''}${e.shift && (isLetter || e.key.length > 1 || e.key === ' ') ? 'Shift+' : ''}${plain}`;
}
