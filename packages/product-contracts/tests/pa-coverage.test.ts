import {it,expect} from 'vitest';
import {paCoverageErrors} from '../../../scripts/contract-inventory/pa-coverage.js';

it('detects new, removed, repeated and unexplained operations',()=>{
 const entry={domain:'chat',operations:'post',permission:'D',rationale:'Requested publication'};
 expect(paCoverageErrors([entry],{chat:{post:1}})).toEqual([]);
 expect(paCoverageErrors([entry],{chat:{create:1}})).toEqual(['duplicate or stale PA operation chat.post','unclassified PA operation chat.create']);
 expect(paCoverageErrors([entry,entry],{chat:{post:1}})).toHaveLength(1);
 expect(paCoverageErrors([{...entry,rationale:''}],{chat:{post:1}})).toHaveLength(1);
});
