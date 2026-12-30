import assert from "node:assert/strict";
import { wantsMarkdown } from "./public-markdown.js";
import worker from "./worker.js";
const origin = "https://verifyistic.com";
const call = (p, accept = "text/html", method = "GET") =>
	worker.fetch(
		new Request(origin + p, { method, headers: { Accept: accept } }),
	);
const sitemap = await (await call("/sitemap.xml")).text();
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
assert.equal(urls.length, 14);
assert.equal(new Set(urls).size, 14);
let mdBytes = 0;
for (const u of urls) {
	const path = new URL(u).pathname;
	const a = await call(path);
	assert.equal(a.status, 200, path);
	const html = await a.text();
	assert(html.includes(`<link rel="canonical" href="${u}">`), path);
	assert.equal([...html.matchAll(/<h1\b/gi)].length, 1, path);
	assert(a.headers.get("vary").includes("Accept"));
	let prev = 0;
	for (const x of html.matchAll(/<h([1-6])\b/gi)) {
		const n = Number(x[1]);
		assert(!prev || n <= prev + 1, `${path} heading hierarchy`);
		prev = n;
	}
	const b = await call(path, "text/markdown");
	assert.equal(b.status, 200, path);
	assert(b.headers.get("content-type").startsWith("text/markdown"));
	assert.equal(b.headers.get("cache-control"), "no-store");
	const md = await b.text();
	assert(md.startsWith(`Source: ${u}`));
	assert(/^# /m.test(md));
	assert(!/<(?:script|style|form|iframe)\b/i.test(md));
	mdBytes += md.length;
	const head = await call(path, "text/markdown", "HEAD");
	assert.equal(head.status, 200);
	assert.equal(await head.text(), "");
}
for (const path of ["/sitemap.html", "/sitemap_index.xml", "/features"]) {
	const r = await call(path, "text/markdown");
	assert.equal(r.status, 301);
	assert(r.headers.get("location").startsWith(origin));
}
const www = await worker.fetch(
	new Request("https://www.verifyistic.com/docs/?x=1"),
);
assert.equal(www.status, 301);
assert.equal(www.headers.get("location"), `${origin}/docs/?x=1`);
for (const accept of ["text/html", "text/markdown"]) {
	const r = await call("/unrelated-missing?test=secret", accept);
	assert.equal(r.status, 404);
	assert.equal(r.headers.get("x-robots-tag"), "noindex");
	const t = await r.text();
	assert(!t.includes("undefined/"));
	assert(!t.includes("test=secret"));
	if (accept === "text/markdown") assert(t.includes("# Page not found"));
	else assert(!t.includes('rel="canonical"'));
}
assert(
	(await call("/app/private", "text/markdown")).headers
		.get("content-type")
		.includes("text/html"),
);
assert(!wantsMarkdown("text/markdown;q=0,text/html"));
assert(!wantsMarkdown("text/markdown;q=0.5,text/html;q=1"));
assert(wantsMarkdown("text/markdown"));
assert.equal((await call("/", "text/markdown", "POST")).status, 405);
const c = await call("/.well-known/api-catalog", "application/linkset+json");
assert.equal(c.status, 200);
assert(c.headers.get("content-type").includes("application/linkset+json"));
assert.equal(
	(await c.json()).linkset[0]["service-desc"][0].href,
	"https://api.verifyistic.com/v1/openapi.json",
);
const llms = await (await call("/llms.txt")).text();
assert(llms.includes("When to use Verifyistic"));
assert(llms.includes("https://verifyistic.com/sitemap/"));
const full = await (await call("/llms-full.txt")).text();
assert(full.includes("When to use Verifyistic"));
console.log(
	JSON.stringify({
		passed: true,
		canonical14: urls.length,
		markdownBytes: mdBytes,
		404: true,
		head: true,
		publicApiCatalog: true,
		privateNoMarkdown: true,
	}),
);
