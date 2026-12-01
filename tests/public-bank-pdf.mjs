import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {prepareEvidenceFile} from '../src/finance/evidence.ts';
import {localStatementReport} from '../src/finance/statement-validation.ts';
import {cleanStatement} from '../src/finance/history.ts';

const folder=process.env.AURUM_PUBLIC_PDF_DIR;
const checkedAt='2026-11-27T10:00:00Z';
// Transcribed independently from the bank-published deposit sections, with
// unprinted balances left null. Source PDFs are deliberately outside the repo.
const examples=[
  {file:'posb.pdf',opening:'3000000',closing:'3510000',mismatch:['P2:R3'],rows:[
    ['2020-12-09','SGD','-50000','2950000'],['2020-12-10','SGD','600000','3550000'],
    ['2020-12-12','SGD','-50000','2950000'],['2020-12-31','SGD','-200',null],
    ['2020-12-31','SGD','10200','3510000']
  ]},
  {file:'dbs-wealth.pdf',opening:'58480768',closing:'58492988',mismatch:[],rows:[
    ['2020-12-30','SGD','-200',null],['2020-12-30','SGD','12420','58492988']
  ]}
];

for(const sample of examples) test('Published PDF deposit table: '+sample.file,{skip:!folder},async()=>{
  const {document}=await prepareEvidenceFile(new File([readFileSync(join(folder,sample.file))],sample.file),checkedAt);
  assert.deepEqual(document.rows.map(row=>[row.posted,row.currency,row.amount,row.observedBalance??null]),sample.rows);
  assert.deepEqual([document.report.opening,document.report.closing],[sample.opening,sample.closing]);
  // Both publishers' examples print DBS Autosave for the extracted account.
  assert.equal(document.report.institution,'DBS');
  assert.deepEqual(document.statementCheck,{discrepancy:'0',mismatch:sample.mismatch});
  assert.equal(cleanStatement(document),!sample.mismatch.length);
  const [report]=localStatementReport([{name:sample.file,digest:document.id,document}],[]);
  assert.deepEqual(report.rowDifferences.map(item=>[item.location,item.difference]),
    sample.file==='posb.pdf'?[['P2:R3','-550000']]:[]);
});

test('Published OCBC scanned layout contains no verifiable transaction table',{skip:!folder},async()=>{
  const {document}=await prepareEvidenceFile(new File([readFileSync(join(folder,'ocbc.pdf'))],'ocbc.pdf'),checkedAt);
  assert.equal(document.status,'unsupported');
  assert.equal(document.rows,undefined);
});
