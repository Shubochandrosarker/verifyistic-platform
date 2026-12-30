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
				body = "window.__mockGoogleLoaded=true;";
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
		const count = () =>
			requests.filter(
				(u) =>
					u.hostname === "www.googletagmanager.com" ||
					u.hostname.endsWith("google-analytics.com"),
			).length;
		const choose = async (value) => {
			await ev(
				`localStorage.setItem('verifyistic-marketing-analytics-v1',${JSON.stringify(value)})`,
			);
		};
		const countNew = async (url, want) => {
			const prior = count();
			await open(url);
			assert.equal(count() - prior, want, url);
		};
		const rootUrl = "https://verifyistic.com/";
		await countNew(rootUrl, 0);
		assert.equal(
			await ev("document.getElementById('vrm-consent').hidden"),
			false,
		);
		assert.equal(
			await ev("document.documentElement.scrollWidth<=innerWidth"),
			true,
		);
		await click("vrm-deny");
		await pause(100);
		assert.equal(count(), 0);
		await countNew(`${rootUrl}features/`, 0);
		assert.equal(
			await ev("localStorage.getItem('verifyistic-marketing-analytics-v1')"),
			"deny",
		);
		await click("vrm-analytics-settings");
		await click("vrm-allow");
		await pause(250);
		assert.equal(count(), 1);
		const queue = await ev("window.dataLayer.map(x=>Array.from(x))");
		const config = queue.find((x) => x[0] === "config");
		const event = queue.find((x) => x[0] === "event");
		assert.equal(config[1], "G-V6G8MP96BC");
		assert.equal(config[2].send_page_view, false);
		assert.equal(config[2].allow_google_signals, false);
		assert.equal(config[2].allow_ad_personalization_signals, false);
		assert.equal(config[2].page_referrer, "");
		assert.equal(config[2].cookie_domain, "none");
		assert.equal(config[2].cookie_prefix, "vrm");
		assert.equal(event[1], "page_view");
		assert.equal(event[2].page_location, `${rootUrl}features/`);
		assert.equal(event[2].page_referrer, "");
		assert.equal(queue.filter((x) => x[0] === "event").length, 1);
		assert.deepEqual(
			queue.find((x) => x[0] === "consent" && x[1] === "default")[2],
			{
				analytics_storage: "denied",
				ad_storage: "denied",
				ad_user_data: "denied",
				ad_personalization: "denied",
			},
		);
		assert.deepEqual(
			queue.find((x) => x[0] === "consent" && x[1] === "update")[2],
			{
				analytics_storage: "granted",
				ad_storage: "denied",
				ad_user_data: "denied",
				ad_personalization: "denied",
			},
		);
		await countNew(`${rootUrl}privacy-policy/`, 1);
		// Reject from settings and verify this property's disable flag/cookie isolation.
		await ev(
			"document.cookie='vrm_ga=synthetic; Path=/; Secure';document.cookie='other_ga=untouched; Path=/; Secure';true",
		);
		await click("vrm-analytics-settings");
		await click("vrm-deny");
		await pause(100);
		assert.equal(await ev("window['ga-disable-G-V6G8MP96BC']"), true);
		assert.equal(await ev("document.cookie.includes('vrm_ga=')"), false);
		assert.equal(
			await ev("document.cookie.includes('other_ga=untouched')"),
			true,
		);
		await countNew(`${rootUrl}docs/`, 0);
		await choose("allow");
		await countNew(`${rootUrl}features/?email=fixture%40example.test`, 0);
		await countNew(`${rootUrl}docs/#private-fragment`, 0);
		// Explicitly navigate without a referrer after dirty location, as a new visit.
		await send("Page.navigate", { url: "about:blank" });
		await pause(150);
		const beforeClean = count();
		await open(`${rootUrl}security/`);
		assert.equal(count() - beforeClean, 1);
		await ev(
			"localStorage.setItem('verifyistic-marketing-analytics-v1','deny');window.dispatchEvent(new StorageEvent('storage',{key:'verifyistic-marketing-analytics-v1',newValue:'deny'}));true",
		);
		assert.equal(await ev("window['ga-disable-G-V6G8MP96BC']"), true);
		await choose("allow");
		await countNew(`${rootUrl}features/`, 1);
		await ev("location.hash='private-fragment';true");
		await pause(150);
		assert.equal(await ev("window['ga-disable-G-V6G8MP96BC']"), true);
		// GPC overrides previously granted storage, including on fresh navigation.
		const injection = await send("Page.addScriptToEvaluateOnNewDocument", {
			source:
				"Object.defineProperty(navigator,'globalPrivacyControl',{value:true,configurable:true});",
		});
		await countNew(`${rootUrl}privacy-policy/`, 0);
		assert.equal(
			await ev("localStorage.getItem('verifyistic-marketing-analytics-v1')"),
			"deny",
		);
		await click("vrm-analytics-settings");
		assert.equal(
			await ev("document.getElementById('vrm-allow').disabled"),
			true,
		);
		await send("Page.removeScriptToEvaluateOnNewDocument", {
			identifier: injection.identifier,
		});
		await countNew(`${rootUrl}redeem/`, 0);
		assert.equal(
			await ev("!!document.getElementById('vrm-analytics-settings')"),
			false,
		);
		await countNew(`${rootUrl}not-a-public-page`, 0);
		assert.equal(
			await ev("!!document.getElementById('vrm-analytics-settings')"),
			false,
		);
		assert(
			requests
				.filter((u) => u.hostname === "www.googletagmanager.com")
				.every((u) => u.search === "?id=G-V6G8MP96BC"),
		);
		console.log(
			JSON.stringify({
				passed: true,
				googleRequestsIntercepted: count(),
				actualNetworkRequests: 0,
				defaultOff: true,
				reject: true,
				persistedConsent: true,
				revoke: true,
				gpc: true,
				queryHashExcluded: true,
				privateErrorExcluded: true,
				noAdvertising: true,
				canonicalManualPageView: true,
				otherCookiesPreserved: true,
				crossTabRevoke: true,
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
