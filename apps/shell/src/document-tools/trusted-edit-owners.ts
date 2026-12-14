/** Explicit Shell build-time approval of bundled edit implementations.
 * A manifest declaration is not permission to execute arbitrary code.
 * Format modules are added only when their implementation is reviewed (04+).
 */
export const TRUSTED_DOCUMENT_EDIT_OWNERS:ReadonlySet<string>=new Set<string>(['weavespace.markdown','weavespace.plaintext','weavespace.json-tools']);
