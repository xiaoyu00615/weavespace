import {createContext,useContext} from 'react';
import type {DocumentToolPresentation} from '../../../../packages/document-tools/presentation.ts';
import type {useDocumentToolExecution} from './useDocumentToolExecution';
type Value={identity:string;model:DocumentToolPresentation;execution:ReturnType<typeof useDocumentToolExecution>};
export const DocumentToolContext=createContext<Value|null>(null);
export function useDocumentToolContext(){return useContext(DocumentToolContext);}
