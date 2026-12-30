import fs from "node:fs";
import path from "node:path";
import worker from "./worker.js";
const dest = process.argv[2];
for (const p of [
	"/",
	"/features/",
	"/privacy-policy/",
	"/docs/",
	"/security/",
	"/not-found",
]) {
	const r = await worker.fetch(new Request(`https://verifyistic.com${p}`));
	const f =
		p === "/"
			? "index.html"
			: r.status === 404
				? "404.html"
				: `${p.replace(/^\/|\/$/g, "")}/index.html`;
	const filename = path.join(dest, f);
	fs.mkdirSync(path.dirname(filename), { recursive: true });
	fs.writeFileSync(filename, await r.text());
	fs.writeFileSync(
		`${filename}.csp`,
		r.headers.get("Content-Security-Policy") || "",
	);
}
