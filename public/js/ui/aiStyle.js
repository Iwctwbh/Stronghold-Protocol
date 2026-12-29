// Load extension styles on demand. A failed request can be retried on the next visit.
export function ensureStyle(href) {
  if (!globalThis.document?.head) return null;
  const existing = document.querySelector('link[rel="stylesheet"][href="' + href + '"]');
  if (existing) return existing;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.onerror = () => link.remove();
  document.head.appendChild(link);
  return link;
}
