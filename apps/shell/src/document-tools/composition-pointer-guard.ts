/** A pointer gesture which began during composition stays denied even if
 * browser focus/default handling ends composition before its click. */
export function createCompositionPointerGuard(){
 let denied:object|null=null;
 return {
  pointerDown(target:object,composing:boolean){denied=composing?target:null;return composing;},
  click(target:object,composing:boolean){const blocked=denied===target;denied=null;return blocked||composing;},
  clear(){denied=null;},
 };
}
