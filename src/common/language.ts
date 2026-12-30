/** "en-US" in the user's own words. Empty if there is no name for it. */
export function languageName(code = ''): string {
  if (!code || code === 'und') return '';
  try {
    const name = new Intl.DisplayNames(navigator.languages as string[], {type: 'language'}).of(code) || '';
    return name && name !== code ? name[0].toUpperCase() + name.slice(1) : '';
  } catch {
    return '';
  }
}
