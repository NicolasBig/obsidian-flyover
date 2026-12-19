// node selftest.js — vérifie les fonctions pures de Flyover (obsidian simulé)
const Module = require("module"), load = Module._load;
Module._load = (n, ...a) => (n === "obsidian" ? new Proxy({}, { get: () => class {} }) : load(n, ...a));
const { interp, lighten, headingPositions } = require("./main.js"), assert = require("assert");

// texte simulé avec l'interface de CodeMirror (doc.lines, doc.line(n) -> { from, text })
const docOf = (text) => {
	const lines = text.split("\n"), starts = [];
	lines.reduce((p, l) => (starts.push(p), p + l.length + 1), 0);
	return { lines: lines.length, line: (n) => ({ from: starts[n - 1], text: lines[n - 1] }) };
};

// interpolation entre repères
assert.equal(interp([0, 100, 1000], [0, 10, 20], 50), 5);
assert.equal(interp([0, 100, 1000], [0, 10, 20], 550), 15);
assert.equal(interp([0, 1000], [0, 100], 1500), 150); // au-delà : la dernière pente continue

// titres de la note seulement : ni frontmatter, ni bloc de code, ni callout
const text = "---\ntitle: # pas un titre\n---\n# Un\ntexte\n```r\n# commentaire R\n```\n> ## dans un callout\n## Deux\n####### trop\n#pasuntitre";
const pos = headingPositions(docOf(text));
assert.deepEqual(pos.map((p) => text.slice(p, text.indexOf("\n", p))), ["# Un", "## Deux"]);
assert.deepEqual(headingPositions(docOf("````\n```\n# dedans\n````\n# dehors")).length, 1); // fence plus courte : toujours dans le bloc

// requêtes affichées comme du code, sans être exécutées une seconde fois
assert.equal(lighten("```dataview\nLIST\n```"), "```text\nLIST\n```");
assert.equal(lighten("~~~ DataviewJS\nx\n~~~"), "~~~ text\nx\n~~~");
assert.equal(lighten("```python\nx\n```"), "```python\nx\n```");
assert.equal(lighten("total `= this.n` et `$= 1`"), "total `​= this.n` et `​$= 1`");
console.log("✓ selftest OK");
