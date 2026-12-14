/** Syntax-only local image reference. NOT an authorization or filesystem resolver.
 * Require a document-relative descendant with a supported raster extension.
 * Never decode a percent escape, normalize traversal, or construct a URL.
 */
export function localImageReference(raw:string):string|null{
 if(typeof raw!=='string'||raw.length===0||raw.length>512||/[\u0000-\u0020\u007f-\u009f\\:%?#<>"|*]/.test(raw))return null;
 const relative=raw.startsWith('./')?raw.slice(2):raw;
 const parts=relative.split('/');
 if(parts.length>32||parts.some(p=>!p||p==='.'||p==='..'||p.endsWith('.')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))return null;
 return /\.(png|jpe?g|webp)$/i.test(relative)?raw:null;
}
