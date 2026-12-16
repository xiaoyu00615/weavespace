import {createContext,useContext,type ReactNode} from 'react';
import type {useProjectWorkbenchLayout} from './use-project-workbench-layout';

type Layout=ReturnType<typeof useProjectWorkbenchLayout>;
const Context=createContext<Layout|null>(null);
export function ProjectWorkbenchLayoutProvider({value,children}:{value:Layout;children:ReactNode}){
 return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useProjectWorkbenchLayoutContext(){
 const value=useContext(Context);
 if(!value)throw Error('Project workbench layout host missing');
 return value;
}
