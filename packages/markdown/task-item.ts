/** One supported flat unordered task item. No nested or ordered task grammar. */
export function parseTaskItem(line:string){
 const match=/^([ \t]*)([-*][ \t]+)\[([ xX])\]([ \t]+)(.*)$/.exec(line);
 if(!match||!match[5].trim())return null;
 const [,indent,bullet,state,space,body]=match;
 return {indent,bullet,checked:state!==' ',space,body,prefix:bullet+'['+state+']'+space};
}
