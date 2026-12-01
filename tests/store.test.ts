import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initial, load, save, storageKey, type StoragePort} from '../src/store.ts';

function memory(): StoragePort {
  const values = new Map<string,string>();
  return {getItem:key => values.get(key) ?? null,setItem:(key,value) => {values.set(key,value);}};
}
test('storage round-trips a preference, edited account, and activity without mutating fixtures', () => {
  const storage = memory();
  const state = initial();
  state.prefs.currency = 'CNY';
  state.prefs.language = 'zh';
  const changed = {...state.accounts[0],name:'Synthetic test'};
  save(storage,{...state,accounts:[changed,...state.accounts.slice(1)]});
  const loaded = load(storage);
  assert.equal(loaded.prefs.currency,'CNY');
  assert.equal(loaded.prefs.language,'zh');
  assert.deepEqual(loaded.accounts[0],changed);
  assert.deepEqual(loaded.entries,state.entries);
  assert.notEqual(initial().accounts[0].name,changed.name);
});
test('malformed state fails without writing over the original', () => {
  const storage = memory();
  storage.setItem(storageKey,'{"schema":99}');
  assert.throws(() => load(storage),/unreadable/);
  assert.equal(storage.getItem(storageKey),'{"schema":99}');
});
