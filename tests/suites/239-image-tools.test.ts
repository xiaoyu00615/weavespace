import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {applyImageViewCommand,stepImageZoom,imageZoomLabel,imageHelpBundle,imageHelpItems,imageViewCommands} from '../../plugins/image-viewer/tools/model.ts';
import {parseDocumentTools} from '../../packages/document-tools/registry.ts';
import {searchDocumentHelp} from '../../packages/document-tools/help.ts';
import {BINARY_PREVIEW_EXTENSIONS} from '../../packages/contracts/readonly-preview.ts';
test('DOC07C-01 viewer-local zoom commands are bounded, reversible to fit and actual size',()=>{
 assert.deepEqual(imageViewCommands.map(c=>c.id),['fit','actual','out','in']);
 assert.equal(applyImageViewCommand(null,'actual'),1);
 assert.equal(applyImageViewCommand(1,'in'),1.25);
 assert.equal(applyImageViewCommand(1.25,'out'),1);
 assert.equal(applyImageViewCommand(8,'fit'),null);
 assert.equal(stepImageZoom(8,1),8);assert.equal(stepImageZoom(.125,-1),.125);
 assert.equal(stepImageZoom(NaN,1),1.25);assert.equal(imageZoomLabel(null),'适应窗口');
});
test('DOC07C-02 shared offline help has no edit actions, exact supported raster scope',()=>{
 const bundle=parseDocumentTools(imageHelpBundle,BINARY_PREVIEW_EXTENSIONS);assert.ok(bundle);
 assert.deepEqual([...bundle.extensions].sort(),[...BINARY_PREVIEW_EXTENSIONS].sort());assert.deepEqual(bundle.commands,[]);
 assert.equal(imageHelpItems.length,5);assert.ok(imageHelpItems.every(i=>i.owner==='weavespace.image-viewer'&&!i.action));
 assert.deepEqual(searchDocumentHelp(imageHelpItems,'16 MiB').map(i=>i.entry.id),['formats']);
 assert.deepEqual(searchDocumentHelp(imageHelpItems,'原始大小').map(i=>i.entry.id),['actual']);
});


test('DOC09C image viewer registers its offline help as a document-tools contribution',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../../plugins/image-viewer/manifest.json',import.meta.url),'utf8'));
 const client=readFileSync(new URL('../../plugins/image-viewer/client.tsx',import.meta.url),'utf8');
 assert.ok(manifest.provides.includes('document.tools'));
 assert.ok(client.includes("'document.tools':imageHelpBundle"));
 assert.deepEqual(imageHelpBundle.commands,[]);
});
