import test from 'node:test';
import assert from 'node:assert/strict';
import {mappedSplitAmount} from '../src/finance/manual-mapping.ts';
import {bankRows,bankHeader} from '../src/finance/evidence.ts';

test('split columns accept exactly one positive amount with blank or zero opposite',()=>{
  for(const zero of ['', '0', '0.00', ' 0.00 ']){
    assert.equal(mappedSplitAmount('1,234.56',zero),'-123456');
    assert.equal(mappedSplitAmount(zero,'42.50'),'4250');
  }
  for(const [d,c] of [['0','0'],['',''],['1','2'],['-1','0'],['0','-1'],['bad','1'],['1','bad']]){
    assert.throws(()=>mappedSplitAmount(d,c),/mapping_invalid/);
  }
});

test('canonical CSV rejects blank and padded transaction references before posting',()=>{
  const csv=(ref:string)=>bankHeader+'\nPOSB,overseas,'+ref+',2026-11-02,2026-11-02,,SGD,-12.43,expense,Purchase,,';
  assert.equal(bankRows(csv('SYN-PUR-1'))[0].reference,'SYN-PUR-1');
  for(const ref of ['SYN-PUR-1 ',' SYN-PUR-1',' ','']){
    assert.throws(()=>bankRows(csv(ref)),/invalidEvidence/);
  }
});
