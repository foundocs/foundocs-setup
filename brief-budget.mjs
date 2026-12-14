import { encode } from 'gpt-tokenizer/encoding/o200k_base';
const options = { disallowedSpecial: new Set() };
export const withinBudget = text => Buffer.byteLength(text) <= 800 || encode(text, options).length <= 800;
