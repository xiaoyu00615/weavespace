import assert from 'node:assert/strict';
import test from 'node:test';
import { openedOrderKey, orderOpenedRows, moveOpenedRow, readOpenedOrder, writeOpenedOrder, OPENED_ORDER_PREFIX } from '../../apps/shell/src/state/opened-document-order.ts';
const scope = { workspaceKey: 'a'.repeat(64), epoch: 1, identityRevision: 2 };
const other = { ...scope, workspaceKey: 'b'.repeat(64) };
const row = (docId: string, projectId: string, path: string) => ({docId,projectId,path,mode:'live' as const,buffer:'draft '+docId,dirty:true});
const a=row('a','project-a','same.md'),b=row('b','project-b','same.md'),c=row('c','project-a','nested/c.md');
const rows=[a,b,c];
function fixture(){const values=new Map<string,string>();return {values,storage:{getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value)}}};}
test('OD01 reorder is a pure permutation; same basenames in different projects remain separate',()=>{
 const moved=moveOpenedRow(rows,'c','a');
 assert.deepEqual(moved,[c,a,b]);assert.equal(moved?.[0],c);assert.deepEqual(rows,[a,b,c]);
 assert.notEqual(openedOrderKey(a),openedOrderKey(b));
 assert.equal(moveOpenedRow(rows,'a','a'),null);assert.equal(moveOpenedRow(rows,'b','c'),null);
 assert.equal(moveOpenedRow(rows,'missing',null),null);assert.equal(moveOpenedRow(rows,'a','missing'),null);
});
test('OD02 persistent order ranks restored rows using stable project/path, never creates documents',()=>{
 const {storage}=fixture(),order=[c,b,a].map(openedOrderKey);
 assert.equal(writeOpenedOrder(storage,scope,scope,order),true);
 const restored=[{...a,docId:'new-a'},{...c,docId:'new-c'},row('d','project-b','new.md')];
 assert.deepEqual(orderOpenedRows(restored,readOpenedOrder(storage,scope)).map(r=>r.docId),['new-c','new-a','d']);
 assert.deepEqual(readOpenedOrder(storage,other),[]);assert.deepEqual(readOpenedOrder(storage,null),[]);
});
test('OD03 stale, unverified, demo-like, corrupted and duplicate records fail closed',()=>{
 const {storage,values}=fixture(),order=rows.map(openedOrderKey);
 assert.equal(writeOpenedOrder(storage,scope,scope,order),true);
 const old=values.get(OPENED_ORDER_PREFIX+scope.workspaceKey);
 for(const now of [null,other,{...scope,epoch:2},{...scope,identityRevision:3}])assert.equal(writeOpenedOrder(storage,scope,now,[...order].reverse()),false);
 assert.equal(writeOpenedOrder(storage,null,scope,order),false);
 assert.equal(writeOpenedOrder(storage,scope,scope,['session:x']),false);
 assert.equal(writeOpenedOrder(storage,scope,scope,[order[0],order[0]]),false);
 assert.equal(writeOpenedOrder(storage,scope,scope,[JSON.stringify(['project-a','../secret'])]),false);
 assert.equal(values.get(OPENED_ORDER_PREFIX+scope.workspaceKey),old);
 values.set(OPENED_ORDER_PREFIX+scope.workspaceKey,JSON.stringify({version:1,workspaceKey:other.workspaceKey,order}));
 assert.deepEqual(readOpenedOrder(storage,scope),[]);
 assert.equal(writeOpenedOrder({getItem:()=>null,setItem:()=>{throw Error('quota')}},scope,scope,order),false);
});
