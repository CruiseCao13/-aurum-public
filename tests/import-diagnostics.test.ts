import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pdfStructure,redactImport} from '../src/finance/import-diagnostics.ts';

test('diagnostics expose field types, page and cell positions without exporting values or identifiers',async()=>{
  const raw=['SAMPLE PRIVATE NAME','SAMPLE STREET 543','ABC-PROOF-987','$12479.12','2026-10-23','45017309','-104.79'];
  const lines=[{page:1,y:702.119,cells:raw.map((text,i)=>({text,x:i*52.125}))}];
  const report=await redactImport({bytesRead:true,fileType:'pdf',pages:2,textLayer:true,extractionRows:1,layout:pdfStructure(lines)},['read','pdf','parse'],undefined,'SAMPLE PRIVATE NAME');
  assert.equal(report.pages,2);
  assert.equal(report.error,'unsupported_layout');
  assert.equal(report.layout[0][1],704);
  assert.match(JSON.stringify(report),/date-year-first/);
  assert.match(JSON.stringify(report),/decimal-point-minus/);
  for(const value of raw) assert.ok(!JSON.stringify(report).includes(value));
  assert.match(report.fingerprint??'',/^[0-9a-f]{32}$/);
});
