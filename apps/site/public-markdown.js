const attr = (tag, name) =>
	tag.match(
		new RegExp(`(?:^|\\s)${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, "i"),
	)?.[2] || "";
const named = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	mdash: "—",
	ndash: "–",
	rsquo: "’",
	lsquo: "‘",
	ldquo: "“",
	rdquo: "”",
	copy: "©",
	hellip: "…",
	middot: "·",
	bull: "•",
	rarr: "→",
	larr: "←",
	times: "×",
};
const decode = (s) =>
	s.replace(/&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi, (all, k) => {
		if (k[0] !== "#") return named[k.toLowerCase()] ?? all;
		const code =
			k[1].toLowerCase() === "x"
				? Number.parseInt(k.slice(2), 16)
				: Number.parseInt(k.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
	});
const link = (href, page) => {
	try {
		const u = new URL(decode(href), page);
		return ["https:", "http:", "mailto:"].includes(u.protocol) ? u.href : null;
	} catch {
		return null;
	}
};
const plain = (s) =>
	decode(s.replace(/<[^>]*>/g, " "))
		.replace(/\s+/g, " ")
		.trim();
const markdownEscape = (s) => s.replace(/[\\[\]`*_]/g, "\\$&");
export function convert(html, page) {
	const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
	if (main === undefined) throw Error(`Missing main content ${page}`);
	const cleaned = main
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(
			/<(script|style|svg|noscript|template|iframe|form|button|select|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
			" ",
		)
		.replace(/<input\b[^>]*>/gi, "");
	let out = "";
	const links = [];
	const lists = [];
	let code = false;
	let pre = false;
	let cell = false;
	const br = () => {
		out = `${out.trimEnd()}\n\n`;
	};
	for (const token of cleaned.match(/<[^>]*>|[^<]+|</gs) || []) {
		if (!token.startsWith("<") || token === "<") {
			let t = decode(token);
			if (!pre) t = t.replace(/\s+/g, " ");
			out += pre || code ? t : markdownEscape(t);
			continue;
		}
		const m = token.match(/^<(\/?)([a-z][a-z\d-]*)\b/i);
		if (!m) continue;
		const closing = !!m[1];
		const tag = m[2].toLowerCase();
		if (/^h[1-6]$/.test(tag)) {
			if (!closing) {
				br();
				out += `${"#".repeat(Number(tag[1]))} `;
			} else br();
			continue;
		}
		if (
			[
				"p",
				"section",
				"article",
				"div",
				"aside",
				"blockquote",
				"details",
				"summary",
				"address",
				"dl",
				"dt",
				"dd",
			].includes(tag)
		) {
			if (
				closing ||
				[
					"p",
					"section",
					"article",
					"blockquote",
					"details",
					"dt",
					"dd",
				].includes(tag)
			)
				br();
			continue;
		}
		if (
			["span", "small", "strong", "em", "b", "i"].includes(tag) &&
			!code &&
			!pre
		) {
			if (closing) out += " ";
			continue;
		}
		if (tag === "br" || tag === "hr") {
			out += "\n";
			continue;
		}
		if (tag === "ul" || tag === "ol") {
			if (!closing) {
				br();
				lists.push({ tag, n: 0 });
			} else {
				lists.pop();
				br();
			}
			continue;
		}
		if (tag === "li") {
			if (!closing) {
				out = `${out.trimEnd()}\n${"  ".repeat(Math.max(0, lists.length - 1))}`;
				const l = lists.at(-1);
				out += l?.tag === "ol" ? `${++l.n}. ` : "- ";
			} else out += "\n";
			continue;
		}
		if (tag === "a") {
			if (!closing) {
				const href = link(attr(token, "href"), page);
				links.push(href);
				if (href) out += "[";
			} else {
				const href = links.pop();
				if (href)
					out = `${out.trimEnd()}](${href.replaceAll("(", "%28").replaceAll(")", "%29")})`;
			}
			continue;
		}
		if (tag === "img" && !closing) {
			const alt = plain(attr(token, "alt"));
			if (alt) out += `[Image: ${markdownEscape(alt)}]`;
			continue;
		}
		if (tag === "pre") {
			if (!closing) {
				br();
				out += "```\n";
				pre = true;
			} else {
				pre = false;
				out = `${out.trimEnd()}\n\`\`\`\n\n`;
			}
			continue;
		}
		if (tag === "code" && !pre) {
			out += "`";
			code = !closing;
			continue;
		}
		if (tag === "tr") {
			if (!closing) {
				out = `${out.trimEnd()}\n- `;
				cell = false;
			} else out += "\n";
			continue;
		}
		if (tag === "td" || tag === "th") {
			if (!closing) {
				if (cell) out = `${out.trimEnd()} | `;
				cell = true;
			}
		}
	}
	let fenced = false;
	const result = out
		.split("\n")
		.map((line) => {
			if (line.trim().startsWith("```")) {
				fenced = !fenced;
				return line.trim();
			}
			return fenced
				? line
				: line
						.trim()
						.replace(/[ \t]+/g, " ")
						.replace(/\s+([,.;:!?])/g, "$1");
		})
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return `${result}\n`;
}

export function wantsMarkdown(accept = "") {
	let md = -1;
	let html = -1;
	let text = -1;
	let any = -1;
	for (const item of accept.toLowerCase().split(",")) {
		const [type, ...params] = item.trim().split(";");
		const qparam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
		const raw = qparam?.slice(2) ?? "1";
		const q = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw)
			? Number(raw)
			: 0;
		if (type.trim() === "text/markdown") md = Math.max(md, q);
		else if (type.trim() === "text/html") html = Math.max(html, q);
		else if (type.trim() === "text/*") text = Math.max(text, q);
		else if (type.trim() === "*/*") any = Math.max(any, q);
	}
	const htmlQ = html >= 0 ? html : text >= 0 ? text : Math.max(0, any);
	return md > 0 && md >= htmlQ;
}
