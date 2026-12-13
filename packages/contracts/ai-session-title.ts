/** Project session title text only; never a filename, scope or authority. */
export function normalizeSessionTitle(value:unknown):string|null{
 if(typeof value!=='string'||value.length>512||/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/.test(value))return null;
 for(let i=0;i<value.length;i++){
  const n=value.charCodeAt(i);
  if(n>=0xd800&&n<=0xdbff){const next=value.charCodeAt(++i);if(!(next>=0xdc00&&next<=0xdfff))return null;}
  else if(n>=0xdc00&&n<=0xdfff)return null;
 }
 const title=value.trim().normalize('NFC');
 return title&&Array.from(title).length<=80?title:null;
}
