/** Bounded read-only binary input formats; no editing or serialization contract. */
export const BINARY_PREVIEW_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;
export const BINARY_PREVIEW_MAX_BYTES = 16 * 1024 * 1024;
export function isBinaryPreviewExtension(extension: string): boolean {
  return (BINARY_PREVIEW_EXTENSIONS as readonly string[]).includes(extension.toLowerCase());
}
