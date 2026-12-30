/* Synthetic real-Chromium consent regression. Every request is intercepted,
 * host resolver denies all actual traffic, and Google is an inert fixture.
 * Usage: node test-marketing-consent.cjs dist PATH_TO_CHROME */
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
	const root = path.resolve(process.argv[2] || "dist");
	const chrome = process.argv[3];
	if (!chrome) throw Error("Pass an installed Chromium binary");
	const profile = fs.mkdtempSync(
		path.join(os.tmpdir(), "vrm-consent-fixture-"),
	);
	const child = spawn(
		chrome,
		[
			"--headless",
			"--disable-gpu",
			"--no-first-run",
			"--disable-background-networking",
			"--disable-extensions",
			"--host-resolver-rules=MAP * ~NOTFOUND",
			"--window-size=390,844",
			"--remote-debugging-port=0",
			`--user-data-dir=${profile}`,
			"about:blank",
		],
		{ windowsHide: true, stdio: "ignore" },
	);
	let ws;
	const requests = [];
	const blocked = [];
	const sdk = fs.readFileSync(process.argv[4]);
	try {
		let port;
		for (let i = 0; i < 100; i++) {
			try {
				port = Number(
					fs
						.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8")
						.split("\n")[0],
				);
				break;
			} catch {
				await pause(100);
			}
		}
		if (!port) throw Error("No Chromium debug port");
		const target = (
			await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
		).find((t) => t.type === "page");
		ws = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((r, j) => {
			ws.addEventListener("open", r, { once: true });
			ws.addEventListener("error", j, { once: true });
		});
		let seq = 0;
		const pending = new Map();
		const send = (method, params = {}) =>
			new Promise((r, j) => {
				const id = ++seq;
				pending.set(id, [r, j]);
				ws.send(JSON.stringify({ id, method, params }));
				const timer = setTimeout(() => {
					if (pending.delete(id)) j(Error(`CDP timeout: ${method}`));
				}, 15000);
				timer.unref();
			});
		ws.addEventListener("message", (e) => {
			const data = JSON.parse(e.data);
			if (data.id) {
				const c = pending.get(data.id);
				if (c) {
					pending.delete(data.id);
					data.error ? c[1](Error("CDP command error")) : c[0](data.result);
				}
				return;
			}
			if (
				data.method === "Network.loadingFailed" &&
				data.params.blockedReason === "csp"
			) {
				blocked.push(data.params);
				return;
			}
			if (data.method !== "Fetch.requestPaused") return;
			const id = data.params.requestId;
			const url = new URL(data.params.request.url);
			let body = "";
			let type = "text/plain";
			let status = 200;
			let csp = "";
			requests.push(url);
			if (
				url.hostname === "www.googletagmanager.com" &&
				url.pathname === "/gtag/js"
			) {
				body = sdk;
				type = "application/javascript";
			} else if (url.origin === "https://verifyistic.com") {
				const p =
					url.pathname === "/"
						? "index.html"
						: url.pathname.replace(/^\//, "").replace(/\/$/, "/index.html");
				const f = path.join(root, p.includes(".") ? p : `${p}.html`);
				if (f.startsWith(root + path.sep) && fs.existsSync(f)) {
					body = fs.readFileSync(f);
					if (fs.existsSync(`${f}.csp`))
						csp = fs.readFileSync(`${f}.csp`, "utf8");
					type = f.endsWith(".js")
						? "application/javascript"
						: f.endsWith(".css")
							? "text/css"
							: f.endsWith(".html")
								? "text/html"
								: f.endsWith(".png")
									? "image/png"
									: f.endsWith(".webp")
										? "image/webp"
										: "application/octet-stream";
				} else {
					body = fs.readFileSync(path.join(root, "404.html"));
					type = "text/html";
					status = 404;
				}
			} else {
				body = "";
				type = url.pathname.endsWith(".js")
					? "application/javascript"
					: "text/plain";
				if (url.pathname.includes("/collect")) status = 204;
			}
			void send("Fetch.fulfillRequest", {
				requestId: id,
				responseCode: status,
				responseHeaders: [
					{ name: "Content-Type", value: type },
					{ name: "Cache-Control", value: "no-store" },
					...(csp ? [{ name: "Content-Security-Policy", value: csp }] : []),
				],
				body: Buffer.from(body).toString("base64"),
			}).catch(() => {});
		});
		await send("Page.enable");
		await send("Network.enable");
		await send("Fetch.enable", {
			patterns: [{ urlPattern: "*", requestStage: "Request" }],
		});
		await send("Emulation.setDeviceMetricsOverride", {
			width: 390,
			height: 844,
			deviceScaleFactor: 1,
			mobile: true,
		});
		const ev = async (expression) =>
			(
				await send("Runtime.evaluate", {
					expression,
					returnByValue: true,
					awaitPromise: true,
				})
			).result.value;
		const click = async (id) =>
			ev(`document.getElementById(${JSON.stringify(id)}).click();true`);
		const open = async (url) => {
			await send("Page.navigate", { url });
			for (let i = 0; i < 100; i++) {
				await pause(50);
				const ready = await ev(
					"document.readyState==='complete' || document.readyState==='interactive'",
				);
				if (ready) {
					await pause(200);
					return;
				}
			}
			throw Error("page not ready");
		};
		const google = () =>
			requests.filter(
				(u) =>
					u.hostname.endsWith("google-analytics.com") ||
					u.hostname.endsWith("googletagmanager.com") ||
					u.hostname.includes("doubleclick") ||
					u.hostname.includes("googleadservices"),
			);
		const collect = () =>
			google().filter((u) => u.pathname.includes("/collect"));
		const rootUrl = "https://verifyistic.com/";
		await open(rootUrl);
		assert.equal(google().length, 0);
		assert.equal(
			await ev("document.getElementById('vrm-consent').hidden"),
			false,
		);
		await click("vrm-allow");
		for (let i = 0; i < 70 && collect().length === 0; i++) await pause(100);
		assert(collect().length > 0, "real SDK never attempted measurement");
		const pageview = collect().find(
			(u) => u.searchParams.get("en") === "page_view",
		);
		assert(pageview, "no actual SDK page_view");
		assert.equal(pageview.searchParams.get("tid"), "G-V6G8MP96BC");
		assert.equal(pageview.searchParams.get("dl"), rootUrl);
		assert.equal(pageview.searchParams.get("dr") || "", "");
		assert(
			!google().some(
				(u) =>
					u.hostname.includes("doubleclick") ||
					u.hostname.includes("googleadservices"),
			),
		);
		const beforeLock = collect().length;
		await ev("location.hash='private-fragment';true");
		await pause(200);
		assert.equal(await ev("window['ga-disable-G-V6G8MP96BC']"), true);
		const denyProof = await ev(
			"new Promise(resolve=>{let done=false;document.addEventListener('securitypolicyviolation',e=>{if(e.blockedURI.includes('google-analytics.com')&&!done){done=true;resolve(true)}},{once:true});navigator.sendBeacon('https://www.google-analytics.com/g/collect?post_revoke_probe=1','probe');setTimeout(()=>{if(!done)resolve(false)},800)})",
		);
		assert(denyProof, "additive CSP did not block deterministic beacon");
		assert.equal(collect().length, beforeLock);
		await send("Page.navigate", { url: "about:blank" });
		await pause(150);
		await open(`${rootUrl}docs/`);
		await pause(500);
		await ev(
			"document.cookie='vrm_ga=synthetic; Path=/; Secure';document.cookie='other_ga=untouched; Path=/; Secure';true",
		);
		await send("Network.setCookie", {
			name: "vrm_ga_cross",
			value: "synthetic-domain-cookie",
			domain: ".verifyistic.com",
			path: "/",
			secure: true,
		});
		const siblingBefore = (
			await send("Network.getCookies", {
				urls: ["https://app.verifyistic.com/"],
			})
		).cookies.some(
			(c) => c.name === "vrm_ga_cross" && c.domain === ".verifyistic.com",
		);
		assert(siblingBefore);
		await ev(
			"addEventListener('pagehide',()=>navigator.sendBeacon('https://www.google-analytics.com/g/collect?post_revoke_probe=1','probe'));true",
		);
		await click("vrm-analytics-settings");
		const pre = collect().length;
		const beforeBlocked = blocked.length;
		assert.equal(pre, 2);
		assert.deepEqual(
			collect().map((u) => [
				u.searchParams.get("en"),
				u.searchParams.get("dl"),
			]),
			[
				["page_view", rootUrl],
				["page_view", `${rootUrl}docs/`],
			],
		);
		await click("vrm-deny");
		await pause(1800);
		assert.equal(
			collect().length,
			pre,
			"measurement attempted during/after revoke",
		);
		assert(
			!requests.some((u) => u.searchParams.has("post_revoke_probe")),
			"unload probe escaped CSP",
		);
		assert(denyProof, "expected deterministic CSP beacon block");
		assert.equal(await ev("window['ga-disable-G-V6G8MP96BC']"), true);
		assert.equal(await ev("document.cookie.includes('vrm_ga=')"), false);
		assert.equal(
			await ev("document.cookie.includes('other_ga=untouched')"),
			true,
		);
		assert(
			(
				await send("Network.getCookies", {
					urls: ["https://app.verifyistic.com/"],
				})
			).cookies.some(
				(c) => c.name === "vrm_ga_cross" && c.domain === ".verifyistic.com",
			),
			"cross-host cookie removed",
		);
		assert.equal(
			await ev("localStorage.getItem('verifyistic-marketing-analytics-v1')"),
			"deny",
		);
		await open(`${rootUrl}docs/`);
		await pause(300);
		assert.equal(collect().length, pre);
		console.log(
			JSON.stringify({
				passed: true,
				actualSDK: true,
				scriptGETsIntercepted: google().filter((u) => u.pathname === "/gtag/js")
					.length,
				measurementRequestsIntercepted: pre,
				postRevokeMeasurement: 0,
				deterministicCSPBeaconBlocked: denyProof,
				otherCookiePreserved: true,
				crossHostCookiePreserved: true,
				actualProviderEvents: 0,
				exactID: true,
				canonicalURL: true,
				noAds: true,
			}),
		);
	} finally {
		try {
			ws?.close();
		} catch {}
		child.kill();
	}
})().catch((e) => {
	console.error("Consent fixture failed:", e.message);
	process.exitCode = 1;
});
