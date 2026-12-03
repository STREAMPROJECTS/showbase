import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createContext, Script } from "node:vm";
import ts from "typescript";
import { generateTicket } from "../dist/games/lotomal/card.js";

// Compare the two pure card generators with identical shuffle choices.
// Only copy named function declarations into a fresh context, without loading the original app.
const source=await readFile(process.argv[2],"utf8");
const parsed=ts.createSourceFile("util.js",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const parts=parsed.statements.filter(s=>ts.isFunctionDeclaration(s) && ["shuffle","generateLotoCard"].includes(s.name?.text));
assert.equal(parts.length,2);
function entropy(seed) {
	let state=seed;
	return ()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;};
}
const context=createContext({},{codeGeneration:{strings:false,wasm:false}});
new Script(parts.map(s=>s.getText(parsed)).join("\n")).runInContext(context,{timeout:1000});
const card=new Script("Math.random=next; JSON.stringify(generateLotoCard())");
for(let seed=0;seed<1000;seed++){
	context.next=entropy(seed);
	const expected=JSON.parse(card.runInContext(context,{timeout:1000}));
	const next=entropy(seed);
	assert.deepEqual(generateTicket(size=>Math.floor(next()*size)),expected);
}
console.log("PASS 1000 complete tickets exactly match the original generator under identical shuffle choices");
