// ==UserScript==
// @name         bilibili 推荐流分区过滤（智能分类版）
// @namespace    http://tampermonkey.net/
// @version      4.1.0
// @author       agent-kit
// @description  官方分类过滤 + 预热缓存 + localStorage 持久化 + 中文分类勾选面板 + 首页分类标签；整批显示零闪现，首页/搜索页发丝缝。
// @match        *://*.bilibili.com/*
// @exclude      *://api.bilibili.com/*
// @exclude      *://api.*.bilibili.com/*
// @exclude      *://message.bilibili.com/*
// @exclude      *://cm.bilibili.com/*
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        unsafeWindow
// @license      MIT
// @run-at       document-start
// ==/UserScript==

(function () {
	"use strict";

	// 暴力猴/油猴沙盒下必须用 unsafeWindow 操作真实页面（fetch/XHR/__pinia 拦截要作用于页面 window）
	const realWin = (typeof unsafeWindow !== "undefined" && unsafeWindow) ? unsafeWindow : window;

	/** ===== 用户配置区 ===== */
	// 默认黑名单（旧 tid 细分类，可用面板勾选覆盖）
	const DEFAULT_BLOCK_TIDS = [
		4, 171, 65, 17, 172, 121, 136, 19, 173, 3, 130, 193, 31, 30, 126, 267, 207,
	];
	const DEFAULT_BLOCK_TNAMES = [];       // 按中文名屏蔽（如 ["翻唱","电竞"]），优先级同 tid
	const ALLOW_TIDS = new Set([]);        // 白名单：命中一律放行
	const ALLOW_TNAMES = new Set([]);

	// 缓存 / 性能
	const CACHE_KEY = "biliFilter_cache_v1";
	const PREF_KEY = "biliFilter_prefs_v1";
	const CACHE_TTL = 30 * 24 * 3600 * 1000; // 缓存 30 天
	const FETCH_CONCURRENCY = 32;
	const FETCH_TIMEOUT_MS = 8000;
	const WAVE_QUIET_MS = 400;
	const WAVE_MAX = 96;
	const NO_BVID_TIMEOUT = 8000;

	// 界面紧凑化（发丝缝）
	const UI_COMPACT = {
		enabled: true,
		headerHeight: 50,
		searchInputMargin: 0,
		gap: 1,
		searchListPadTop: 0,
		homeFloorPadBottom: 0,
	};

	// 分类标签：首页卡片左上角显示分类名（复用过滤缓存，零额外请求）
	const CATEGORY_TAG = {
		enabled: true,   // 是否显示分类标签（暴力猴菜单可切换，持久化）
		showTid: true,   // 是否同时显示 tid 数字，如 "动画#1"
	};

	// 预置分类骨架（tid + 中文名）。勾选时 tid/中文名双写，数字改版后中文名仍生效。
	// 注意：这是常见分区骨架，不保证 100% 覆盖；面板"已观察到"区会补上你实际刷到、真实反查到的分类。
	const CATEGORY_GROUPS = [
		{ group: "动画", items: [
			[1, "动画"], [24, "MAD"], [25, "MMD"], [47, "短片·手书·配音"],
			[86, "手办·模玩"], [192, "特摄"], [198, "动漫杂谈"],
		]},
		{ group: "番剧·国创", items: [[13, "番剧"], [167, "国创"]] },
		{ group: "音乐", items: [
			[3, "音乐"], [130, "音乐综合"], [31, "翻唱"], [193, "MV"],
			[30, "VOCALOID"], [126, "音舞"], [267, "音乐新分区"], [2024, "歌曲/MV"],
		]},
		{ group: "舞蹈", items: [
			[129, "舞蹈"], [20, "宅舞"], [18, "舞技"], [176, "明星舞蹈"],
			[217, "中国舞"], [199, "舞蹈综合"],
		]},
		{ group: "游戏", items: [
			[4, "游戏"], [171, "电竞"], [65, "网游"], [17, "单机"], [172, "手游"],
			[121, "GMV"], [136, "音游"], [19, "Mugen"],
			[2070, "电竞·LOL"], [2071, "CS/FPS"], [2064, "单机RPG"],
			[2065, "MMORPG"], [2041, "游戏综合"], [2075, "单机"],
		]},
		{ group: "棋牌", items: [[173, "桌游棋牌"], [2077, "棋牌"], [2079, "棋牌·其他"]] },
		{ group: "知识", items: [
			[36, "知识"], [201, "科学科普"], [208, "人文历史"],
			[209, "社科·法律·心理"], [210, "职场经验"], [228, "演讲"], [229, "公开课"],
			[122, "野生技能协会"],
		]},
		{ group: "科技·数码", items: [
			[188, "科技"], [95, "数码"], [96, "软件应用"], [98, "工业·工程·机械"], [231, "科技数码"],
		]},
		{ group: "美食", items: [
			[211, "美食"], [212, "美食制作"], [213, "美食侦探"],
			[214, "美食测评"], [215, "田园美食"], [216, "美食记录"],
		]},
		{ group: "动物圈", items: [
			[218, "喵星人"], [219, "汪星人"], [220, "大熊猫"],
			[221, "野生动物"], [222, "爬宠"],
		]},
		{ group: "汽车", items: [
			[223, "汽车"], [224, "赛车"], [225, "改装玩车"], [226, "摩托车"],
			[227, "车主生活"], [230, "汽车生活"],
		]},
		{ group: "运动", items: [
			[234, "运动"], [235, "篮球"], [236, "足球"], [237, "健身"],
			[238, "竞技体育"], [239, "运动综合"],
		]},
		{ group: "生活", items: [
			[160, "生活"], [161, "搞笑"], [162, "亲子"], [163, "出行"],
			[164, "三农"], [165, "家居房产"], [166, "手工"], [21, "日常"], [138, "生活杂谈"],
		]},
		{ group: "时尚", items: [
			[155, "时尚"], [156, "美妆护肤"], [157, "仿妆cos"],
			[158, "穿搭"], [159, "时尚潮流"],
		]},
		{ group: "鬼畜", items: [[119, "鬼畜"], [120, "鬼畜调教"]] },
		{ group: "娱乐", items: [[5, "娱乐"], [71, "娱乐杂谈"], [137, "粉丝剪辑"]] },
		{ group: "影视", items: [
			[181, "影视"], [182, "影视杂谈"], [183, "影视剪辑"],
			[184, "短片"], [185, "影视吐槽"],
		]},
		{ group: "纪录片·电影·剧集", items: [[177, "纪录片"], [23, "电影"], [11, "电视剧"]] },
		{ group: "资讯", items: [
			[203, "资讯"], [204, "热点"], [205, "环球"], [206, "社会"],
			[207, "电竞资讯"], [2087, "赛事解说"],
		]},
	];
	// tid -> 中文名全局映射（内置骨架）。B 站 API 的 tname 常返回空字符串，用它兜底反查。
	const tidNameMap = new Map();
	for (const g of CATEGORY_GROUPS) for (const [id, name] of g.items) if (!tidNameMap.has(id)) tidNameMap.set(id, name);
	/** ===== 配置区结束 ===== */

	// 运行时偏好（面板勾选后写 localStorage）
	let blockTids = new Set(DEFAULT_BLOCK_TIDS);
	let blockTnames = new Set(DEFAULT_BLOCK_TNAMES);

	// 分类缓存：bvid -> {tid,tidV2,tname,tnameV2,ts} | {err:1,ts}
	const cache = new Map();
	const pending = new Map();
	let cacheHits = 0, cacheMisses = 0, filteredCount = 0;
	let saveTimer = null;
	const listeners = new Set();

	/** ---------- 持久化：缓存 + 偏好 ---------- */
	function loadCache() {
		try {
			const obj = JSON.parse(localStorage.getItem(CACHE_KEY) || "{}");
			const now = Date.now();
			let n = 0;
			for (const k in obj) {
				const v = obj[k];
				if (!v || !v.ts) continue;
				// 失败项只保留 5 分钟，避免风控后 30 天都不再重试
				const ttl = v.err ? 5 * 60 * 1000 : CACHE_TTL;
				if (now - v.ts < ttl) { cache.set(k, v); n++; }
			}
			if (n) console.log(`[bili分类] 从本地缓存恢复 ${n} 条分类`);
		} catch {}
	}
	function scheduleSave() {
		if (saveTimer) return;
		saveTimer = setTimeout(() => {
			saveTimer = null;
			try {
				const obj = {};
				for (const [k, v] of cache) obj[k] = v;
				localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
			} catch {}
		}, 2000);
	}
	function loadPrefs() {
		try {
			const p = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
			if (Array.isArray(p.blockTids)) blockTids = new Set(p.blockTids.map(Number));
			if (Array.isArray(p.blockTnames)) blockTnames = new Set(p.blockTnames);
			if (typeof p.enabled === "boolean") filterEnabled = p.enabled;
			if (typeof p.panelVisible === "boolean") panelVisible = p.panelVisible;
			if (typeof p.categoryTag === "boolean") CATEGORY_TAG.enabled = p.categoryTag;
		} catch {}
	}
	function savePrefs() {
		try {
			localStorage.setItem(PREF_KEY, JSON.stringify({
				blockTids: [...blockTids],
				blockTnames: [...blockTnames],
				enabled: filterEnabled,
				panelVisible: panelVisible,
				categoryTag: CATEGORY_TAG.enabled,
			}));
		} catch {}
	}
	let filterEnabled = true;
	let panelVisible = true;      // 右下角面板是否显示（暴力猴菜单可切换）
	let menuId = null;
	let tagMenuId = null;

	/** ---------- 过滤判定（tname 中文名优先，tid 数字辅助） ---------- */
	function blockReason(info) {
		if (!filterEnabled) return null;
		if (!info || info.err) return null; // 缓存失败 → 宁可漏过
		const tid = info.tid;
		const tidV2 = info.tidV2;
		const tname = info.tname || info.tnameV2 || "";
		if (ALLOW_TIDS.has(tid) || ALLOW_TNAMES.has(tname)) return null;
		if (blockTids.has(tid)) return `${tname || "分类"}#${tid}`;
		if (tname && blockTnames.has(tname)) return `分类:${tname}`;
		if (tidV2 && blockTids.has(tidV2)) return `${tname || "分区"}v2:${tidV2}`;
		return null;
	}

	/** ---------- 分类反查（全局唯一，L1 预热与 L2 共用） ---------- */
	function fetchInfo(bvid) {
		if (cache.has(bvid)) { cacheHits++; return Promise.resolve(cache.get(bvid)); }
		if (pending.has(bvid)) return pending.get(bvid);
		cacheMisses++;
		const p = (async () => {
			const ctrl = typeof AbortController === "function" ? new AbortController() : null;
			const timer = ctrl ? setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS) : null;
			try {
				const opts = { credentials: "include" };
				if (ctrl) opts.signal = ctrl.signal;
				const r = await fetch(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`, opts);
				const j = await r.json();
				const d = j && j.data;
				// B 站改版后 tname 常为空字符串：用内置映射表按 tid 兜底补名
				const info = d ? { tid: d.tid, tidV2: d.tid_v2, tname: d.tname || tidNameMap.get(d.tid) || "", tnameV2: d.tname_v2 || "", ts: Date.now() } : { err: 1, ts: Date.now() };
				cache.set(bvid, info);
				scheduleSave();
				for (const fn of listeners) { try { fn(); } catch {} }
				return info;
			} catch {
				const e = { err: 1, ts: Date.now() };
				cache.set(bvid, e);
				return e;
			} finally {
				if (timer) clearTimeout(timer);
				pending.delete(bvid);
			}
		})();
		pending.set(bvid, p);
		return p;
	}
	async function resolveBatch(bvids) {
		const uniq = [...new Set(bvids)].filter(Boolean);
		const todo = uniq.filter(b => !cache.has(b));
		cacheHits += uniq.length - todo.length; // 命中统计：已在缓存里的不查网络
		for (let i = 0; i < todo.length; i += FETCH_CONCURRENCY) {
			await Promise.all(todo.slice(i, i + FETCH_CONCURRENCY).map(fetchInfo));
		}
	}

	/** ---------- UI：顶栏 + 搜索页/首页发丝缝 ---------- */
	function installCompactCss() {
		if (!UI_COMPACT.enabled) return;
		const g = UI_COMPACT.gap;
		const css = `
.bili-header .bili-header__bar { height: ${UI_COMPACT.headerHeight}px !important; }
.search-layout .search-header .search-input { margin: ${UI_COMPACT.searchInputMargin}px 0 ${UI_COMPACT.searchInputMargin}px !important; }
html body .search-layout .video.i_wrapper.search-all-list { padding-top: ${UI_COMPACT.searchListPadTop}px !important; }
html body .search-layout .video-list.row > [class*="mb_x"] { margin-bottom: ${g}px !important; padding-left: ${g / 2}px !important; padding-right: ${g / 2}px !important; }
html body .search-layout .video-list.row { margin-left: -${g / 2}px !important; margin-right: -${g / 2}px !important; }
html body .search-layout .bili-video-card__info,
html body .search-layout .bili-video-card__info--bottom,
html body .bili-video-card__info,
html body .bili-video-card__info--bottom { margin-top: ${g}px !important; }
html body .search-layout .search-conditions { margin-top: ${g}px !important; }
html body .search-layout .flex_center.mt_x50.mb_x50 { margin: ${g}px 0 !important; }
html body .recommended-container_floor-aside .container.is-version8 { gap: ${g}px !important; }
html body .recommended-container_floor-aside { padding-bottom: ${UI_COMPACT.homeFloorPadBottom}px !important; }
`.trim();
		function inject() {
			if (document.getElementById("bili-compact-style")) return;
			const el = document.createElement("style");
			el.id = "bili-compact-style";
			el.textContent = css;
			(document.head || document.documentElement).appendChild(el);
		}
		if (document.documentElement) inject();
		else document.addEventListener("DOMContentLoaded", inject, { once: true });

		function forceSearchInputMargin() {
			if (!/search\.bilibili\.com$/.test(location.hostname)) return;
			for (const el of document.querySelectorAll(".search-input")) {
				if (el.dataset.biliCompactApplied === "1") continue;
				el.dataset.biliCompactApplied = "1";
				el.style.setProperty("margin", `${UI_COMPACT.searchInputMargin}px 0 ${UI_COMPACT.searchInputMargin}px`, "important");
			}
		}
		forceSearchInputMargin();
		setInterval(forceSearchInputMargin, 600);
		new MutationObserver(forceSearchInputMargin).observe(document.documentElement || document.body, { childList: true, subtree: true });
	}
	/** ---------- 分类标签样式（一次性注入，绝对定位不参与布局；默认隐藏，hover 卡片时显示） ---------- */
	function installTagCss() {
		if (!CATEGORY_TAG.enabled) return;
		const css = `
 .feed-card, .bili-feed-card, .bili-video-card { position: relative; }
 .bili-filter-tag { position: absolute; z-index: 20; top: 6px; left: 6px; max-width: calc(100% - 12px); padding: 3px 6px; border-radius: 4px; background: rgba(0,0,0,.62); color: #fff; font-size: 11px; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none; user-select: none; box-shadow: 0 1px 3px rgba(0,0,0,.4); opacity: 0; transition: opacity .15s ease; }
 .feed-card:hover .bili-filter-tag,
 .bili-feed-card:hover .bili-filter-tag,
 .bili-video-card:hover .bili-filter-tag { opacity: 1; }
 `.trim();
		function inject() {
			if (document.getElementById("bili-cat-tag-style")) return;
			const el = document.createElement("style");
			el.id = "bili-cat-tag-style";
			el.textContent = css;
			(document.head || document.documentElement).appendChild(el);
		}
		if (document.documentElement) inject();
		else document.addEventListener("DOMContentLoaded", inject, { once: true });
	}
	/** ---------- 分类标签开关：持久化 + 应用/清除 ---------- */
	function setCategoryTagEnabled(v) {
		CATEGORY_TAG.enabled = !!v;
		savePrefs();
		if (CATEGORY_TAG.enabled) installTagCss();
		else {
			const st = document.getElementById("bili-cat-tag-style");
			if (st) st.remove();
			for (const el of document.querySelectorAll(".bili-filter-tag")) el.remove();
		}
		for (const el of document.querySelectorAll("[data-bili-cat-tagged]")) el.removeAttribute("data-bili-cat-tagged");
		recheckAll();
		console.log(`[bili分类] 分类标签已${CATEGORY_TAG.enabled ? "显示" : "隐藏"}`);
	}

	/** ---------- L0：SSR 源头拦截（带 tid 时直接剔除 + 预热） ---------- */
	function installSourceFilter() {
		const BUDGET = 12000;
		function deepScan(node, depth, b, onItem) {
			if (depth > 14 || b.n > BUDGET || !node || typeof node !== "object") return;
			if (b.seen.has(node)) return;
			b.seen.add(node);
			if (Array.isArray(node)) {
				if (node.length && node[0] && typeof node[0] === "object" &&
					("bvid" in node[0] || "tid" in node[0] || "tid_v2" in node[0] || "archive" in node[0])) {
					for (let i = node.length - 1; i >= 0; i--) {
						const it = node[i];
						const cand = it && it.archive && typeof it.archive === "object" ? it.archive : it;
						if (!cand || typeof cand !== "object") continue;
						if (cand.bvid) onItem(cand);
						if (blockReason(cand)) { node.splice(i, 1); b.removed++; }
					}
					return;
				}
				for (const el of node) deepScan(el, depth + 1, b, onItem);
				return;
			}
			for (const k of Object.keys(node)) {
				try { deepScan(node[k], depth + 1, b, onItem); } catch {}
				b.n++;
				if (b.n > BUDGET) return;
			}
		}
		let _pinia;
		try {
			const desc = Object.getOwnPropertyDescriptor(realWin, "__pinia");
			if (desc && "value" in desc && desc.value) _pinia = desc.value;
			Object.defineProperty(realWin, "__pinia", {
				configurable: true,
				get() { return _pinia; },
				set(v) {
					try {
						const b = { n: 0, removed: 0, seen: new WeakSet() };
						const bvids = [];
						deepScan(v, 0, b, it => { if (it.bvid) bvids.push(it.bvid); });
						if (bvids.length) resolveBatch(bvids); // 预热
						if (b.removed) console.log(`[bili分类][L0] SSR 剔除 ${b.removed}`);
					} catch {}
					_pinia = v;
				},
			});
		} catch (e) {
			console.log("[bili分类] L0 安装失败", e);
		}
	}

	/** ---------- L1：接口拦截 + 预热（核心优化：响应阶段就提前反查） ---------- */
	const RCMD_RE = /web-interface.*(?:feed\/)?rcmd|dynamic\/feed/;
	function warmFromPayload(payload) {
		if (!payload || !payload.data) return;
		const bvids = [];
		for (const key of ["item", "items"]) {
			if (Array.isArray(payload.data[key])) {
				for (const it of payload.data[key]) if (it && it.bvid) bvids.push(it.bvid);
			}
		}
		if (bvids.length) resolveBatch(bvids); // 不阻塞响应
	}
	const origFetch = realWin.fetch;
	if (typeof origFetch === "function") {
		realWin.fetch = async function (...args) {
			const res = await origFetch.apply(this, args);
			try {
				const url = typeof args[0] === "string" ? args[0] : args[0]?.url ?? "";
				if (!RCMD_RE.test(url)) return res;
				const payload = await res.clone().json();
				warmFromPayload(payload);
				// 若接口自带分类字段，直接剔除（兼容 B 站改版）
				for (const key of ["item", "items"]) {
					if (Array.isArray(payload.data?.[key])) payload.data[key] = payload.data[key].filter(it => !blockReason(it));
				}
				return new Response(JSON.stringify(payload), { status: res.status, statusText: res.statusText, headers: res.headers });
			} catch { return res; }
		};
	}
	const OrigXHR = realWin.XMLHttpRequest;
	if (typeof OrigXHR === "function") {
		const origOpen = OrigXHR.prototype.open;
		OrigXHR.prototype.open = function (method, url, ...rest) {
			this.__biliFilterUrl = String(url ?? "");
			return origOpen.call(this, method, url, ...rest);
		};
		const origSend = OrigXHR.prototype.send;
		OrigXHR.prototype.send = function (...args) {
			if (RCMD_RE.test(this.__biliFilterUrl ?? "")) {
				this.addEventListener("readystatechange", function () {
					if (this.readyState !== 4 || !this.response) return;
					try {
						const payload = JSON.parse(this.response);
						warmFromPayload(payload);
						for (const key of ["item", "items"]) {
							if (Array.isArray(payload.data?.[key])) payload.data[key] = payload.data[key].filter(it => !blockReason(it));
						}
						const json = JSON.stringify(payload);
						Object.defineProperty(this, "response", { value: json, writable: false });
						Object.defineProperty(this, "responseText", { value: json, writable: false });
					} catch {}
				});
			}
			return origSend.apply(this, args);
		};
	}

	/** ---------- L2：DOM wrapper 聚合 + 缓存查表 + 整批显示 ---------- */
	let recheckAll = () => {};
	function installDomCleaner() {
		if (location.hostname.replace(/^www\./, "") !== "bilibili.com" || !/^\/(index\.html)?$/.test(location.pathname)) return;

		const pendingWrap = new WeakMap();
		const wrapperCache = new WeakMap();
		let wave = new Map();
		let waveTimer = null;
		const noBvid = new Map();

		function wrapperOf(card) {
			if (wrapperCache.has(card)) return wrapperCache.get(card);
			const w = card.closest(".feed-card") || card.closest(".bili-feed-card") || card;
			wrapperCache.set(card, w);
			return w;
		}
		function bvidOf(el) {
			const href = el.querySelector?.('a[href*="/video/BV"]')?.getAttribute("href") ?? "";
			const m = href.match(/(BV[0-9A-Za-z]{10})/);
			return m ? m[1] : null;
		}
		function park(w) {
			if (!w || w.dataset.biliState) return;
			w.dataset.biliState = "pending";
			w.style.setProperty("visibility", "hidden", "important");
			w.style.setProperty("pointer-events", "none", "important");
		}
		function release(w) {
			if (!w || w.dataset.biliState === "filtered") return;
			w.dataset.biliState = "released";
			w.style.removeProperty("visibility");
			w.style.removeProperty("pointer-events");
		}
		function hide(w, why) {
			if (!w || w.dataset.biliState === "filtered") return;
			w.dataset.biliState = "filtered";
			w.style.removeProperty("visibility");
			w.style.removeProperty("pointer-events");
			w.style.setProperty("display", "none", "important");
			filteredCount++;
			console.log(`[bili分类] 隐藏 ${why}`);
		}
		/** 放行时贴分类标签（复用过滤缓存，零额外请求；每个 wrapper 只贴一次） */
		function addCategoryTag(w, bvids) {
			if (!CATEGORY_TAG.enabled || w.dataset.biliCatTagged) return;
			let name = null, tid = null;
			for (const b of bvids) {
				const info = cache.get(b);
				if (info && !info.err) {
					name = info.tname || info.tnameV2 || null;
					tid = info.tid || info.tidV2 || null;
					if (name || tid) break;
				}
			}
			// tname 为空时用内置映射按 tid 兜底（兼容旧缓存里 tname 为空的数据）
			if (!name && tid) name = tidNameMap.get(tid) || null;
			let label;
			if (name) label = CATEGORY_TAG.showTid && tid ? `${name}#${tid}` : name;
			else if (tid) label = `#${tid}`;
			else label = "未知";
			const el = document.createElement("span");
			el.className = "bili-filter-tag";
			el.textContent = label;
			w.appendChild(el);
			w.dataset.biliCatTagged = "1";
		}

		async function flushWave() {
			waveTimer = null;
			const current = wave;
			wave = new Map();
			if (!current.size) return;
			const all = new Set();
			for (const set of current.values()) for (const b of set) all.add(b);
			const missing = [...all].filter(b => !cache.has(b));
			cacheHits += all.size - missing.length; // 命中统计
			if (missing.length) await resolveBatch(missing);
			for (const [w, bvids] of current) {
				let reason = null;
				for (const b of bvids) {
					const r = blockReason(cache.get(b));
					if (r) { reason = r; break; }
				}
				if (reason) hide(w, reason);
				else { addCategoryTag(w, bvids); release(w); }
			}
			updatePanelStats();
		}
		function scheduleFlush() {
			if (wave.size >= WAVE_MAX) {
				if (waveTimer) { clearTimeout(waveTimer); waveTimer = null; }
				flushWave();
			} else {
				if (waveTimer) clearTimeout(waveTimer);
				waveTimer = setTimeout(flushWave, WAVE_QUIET_MS);
			}
		}
		function discover() {
			const groups = new Map();
			for (const c of document.querySelectorAll(".bili-video-card")) {
				const w = wrapperOf(c);
				if (!w || w.dataset.biliState) continue;
				if (!groups.has(w)) groups.set(w, new Set());
				const b = bvidOf(c);
				if (b) groups.get(w).add(b);
			}
			let added = 0;
			for (const [w, bvids] of groups) {
				if (!bvids.size) { if (!noBvid.has(w)) noBvid.set(w, Date.now()); continue; }
				park(w);
				wave.set(w, bvids);
				added++;
			}
			if (added) scheduleFlush();
		}

		recheckAll = async () => {
			const groups = new Map();
			for (const c of document.querySelectorAll(".bili-video-card")) {
				const w = wrapperOf(c);
				if (!w) continue;
				if (!groups.has(w)) groups.set(w, new Set());
				const b = bvidOf(c);
				if (b) groups.get(w).add(b);
			}
			const all = new Set();
			for (const set of groups.values()) for (const b of set) all.add(b);
			await resolveBatch([...all].filter(b => !cache.has(b)));
			for (const [w, bvids] of groups) {
				w.dataset.biliState = "";
				w.style.removeProperty("display");
				w.style.removeProperty("visibility");
				w.style.removeProperty("pointer-events");
				let reason = null;
				for (const b of bvids) {
					const r = blockReason(cache.get(b));
					if (r) { reason = r; break; }
				}
				if (reason) hide(w, reason);
				else { addCategoryTag(w, bvids); release(w); }
			}
			updatePanelStats();
		};

		setInterval(() => {
			const now = Date.now();
			for (const [w, ts] of noBvid) {
				if (w.dataset.biliState) { noBvid.delete(w); continue; }
				const b = bvidOf(w);
				if (b) {
					noBvid.delete(w); park(w); wave.set(w, new Set([b])); scheduleFlush();
				} else if (now - ts > NO_BVID_TIMEOUT) {
					release(w); noBvid.delete(w);
				}
			}
		}, 1000);

		const start = () => {
			discover();
			const root = document.querySelector(".bili-feed4") || document.body;
			let obsTimer = null;
			new MutationObserver(() => {
				if (obsTimer) return;
				obsTimer = setTimeout(() => { obsTimer = null; discover(); }, 120);
			}).observe(root, { childList: true, subtree: true });
		};
		if (document.body) start();
		else document.addEventListener("DOMContentLoaded", start);
	}

	/** ---------- 中文分类勾选面板 ---------- */
	let panelBody = null, panelStats = null;
	function updatePanelStats() {
		if (!panelStats) return;
		panelStats.textContent = `已缓存 ${cache.size} · 命中 ${cacheHits} · 新查 ${cacheMisses} · 已隐藏 ${filteredCount}`;
	}
	function buildCategoryMap() {
		const map = new Map(); // tid -> 中文名
		for (const g of CATEGORY_GROUPS) for (const [id, name] of g.items) map.set(id, name);
		// 从缓存补充真实分类名
		for (const info of cache.values()) {
			if (info.err || !info.tid) continue;
			const name = info.tname || info.tnameV2;
			if (name && !map.has(info.tid)) map.set(info.tid, name);
		}
		return map;
	}
	function renderPanelBody() {
		if (!panelBody) return;
		const known = buildCategoryMap();
		const selected = new Set([...blockTids].map(Number));
		let html = `<div style="font-size:11px;color:#aaa;margin-bottom:6px">勾选即屏蔽，自动保存。tid 数字为主键，名称来自 B 站真实分类。</div>`;
		html += `<label style="display:flex;align-items:center;gap:6px;margin:4px 0;padding:3px;background:#2a2a2a;border-radius:4px"><input type="checkbox" id="biliFilterEnable" ${filterEnabled ? "checked" : ""} style="accent-color:#fb7299"><b style="color:#fb7299">启用过滤</b></label>`;
		html += `<label style="display:flex;align-items:center;gap:6px;margin:4px 0;padding:3px;background:#2a2a2a;border-radius:4px"><input type="checkbox" id="biliFilterTag" ${CATEGORY_TAG.enabled ? "checked" : ""} style="accent-color:#00a1d6"><b style="color:#00a1d6">显示分类标签</b></label>`;
		for (const g of CATEGORY_GROUPS) {
			html += `<div style="margin:7px 0 3px;color:#fb7299;font-weight:bold">${g.group}</div>`;
			for (const [id, name] of g.items) {
				html += `<label style="display:inline-flex;align-items:center;gap:3px;margin:2px 8px 2px 0;font-size:11px;white-space:nowrap"><input type="checkbox" class="biliFilterCat" value="${id}" data-name="${name}" ${selected.has(id) ? "checked" : ""} style="accent-color:#fb7299">${name}<span style="color:#777">#${id}</span></label>`;
			}
		}
		// 缓存里观察到但未预置的分类
		const extra = [];
		for (const [tid, name] of known) {
			if (!CATEGORY_GROUPS.some(g => g.items.some(it => it[0] === tid))) extra.push([tid, name]);
		}
		if (extra.length) {
			html += `<div style="margin:7px 0 3px;color:#00a1d6;font-weight:bold">已观察到的分类（真实缓存）</div>`;
			for (const [id, name] of extra.slice(0, 40)) {
				html += `<label style="display:inline-flex;align-items:center;gap:3px;margin:2px 8px 2px 0;font-size:11px;white-space:nowrap"><input type="checkbox" class="biliFilterCat" value="${id}" data-name="${name}" ${selected.has(id) ? "checked" : ""} style="accent-color:#00a1d6">${name}<span style="color:#777">#${id}</span></label>`;
			}
		}
		html += `<div style="display:flex;gap:6px;margin-top:9px"><button id="biliFilterClear" style="flex:1;font-size:11px;padding:4px;cursor:pointer">清空缓存</button><button id="biliFilterReset" style="flex:1;font-size:11px;padding:4px;cursor:pointer">恢复默认</button></div>`;
		panelBody.innerHTML = html;

		panelBody.querySelector("#biliFilterEnable").onchange = e => {
			filterEnabled = e.target.checked; savePrefs(); recheckAll();
		};
		panelBody.querySelector("#biliFilterTag").onchange = e => {
			setCategoryTagEnabled(e.target.checked);
		};
		panelBody.querySelectorAll(".biliFilterCat").forEach(cb => {
			cb.onchange = () => {
				const id = Number(cb.value);
				const name = cb.getAttribute("data-name") || "";
				if (cb.checked) {
					blockTids.add(id);
					if (name) blockTnames.add(name); // 双写中文名，tid 改版后仍生效
				} else {
					blockTids.delete(id);
					if (name) blockTnames.delete(name);
				}
				savePrefs(); recheckAll();
			};
		});
		panelBody.querySelector("#biliFilterClear").onclick = () => {
			cache.clear(); try { localStorage.removeItem(CACHE_KEY); } catch {}
			updatePanelStats(); console.log("[bili分类] 缓存已清空");
		};
		panelBody.querySelector("#biliFilterReset").onclick = () => {
			blockTids = new Set(DEFAULT_BLOCK_TIDS); blockTnames = new Set(DEFAULT_BLOCK_TNAMES);
			savePrefs(); renderPanelBody(); recheckAll();
		};
		updatePanelStats();
	}
	function installPanel() {
		if (location.hostname.replace(/^www\./, "") !== "bilibili.com") return;
		const wrap = document.createElement("div");
		wrap.id = "biliFilterPanel";
		wrap.style.cssText = "position:fixed;right:12px;bottom:12px;z-index:99999;font-family:system-ui,sans-serif;color:#fff;background:rgba(20,20,20,.94);border:1px solid #fb7299;border-radius:8px;box-shadow:0 4px 18px rgba(0,0,0,.5);font-size:12px;";
		wrap.innerHTML = `<div id="biliFilterHead" style="padding:6px 10px;cursor:pointer;user-select:none;color:#fb7299;font-weight:bold">⚙ 分类过滤 <span id="biliFilterCount" style="color:#aaa;font-weight:normal"></span></div><div id="biliFilterBody" style="display:none;max-height:52vh;overflow:auto;padding:0 10px 10px;width:330px"></div>`;
		(document.body || document.documentElement).appendChild(wrap);
		wrap.style.display = panelVisible ? "" : "none";
		document.documentElement.dataset.biliFilterPanel = panelVisible ? "on" : "off";
		panelBody = wrap.querySelector("#biliFilterBody");
		panelStats = wrap.querySelector("#biliFilterCount");
		let open = false;
		wrap.querySelector("#biliFilterHead").onclick = () => {
			open = !open;
			panelBody.style.display = open ? "block" : "none";
			if (open) renderPanelBody();
		};
		// 新分类缓存进来时刷新面板（节流）
		let t = null;
		listeners.add(() => {
			if (!open) return;
			if (t) return;
			t = setTimeout(() => { t = null; renderPanelBody(); }, 1500);
		});
		updatePanelStats();
	}

	/** ---------- 暴力猴下拉菜单：显示/隐藏右下角分类面板 ---------- */
	function setPanelVisible(v, persist) {
		panelVisible = !!v;
		const el = document.getElementById("biliFilterPanel");
		if (el) el.style.display = panelVisible ? "" : "none";
		document.documentElement.dataset.biliFilterPanel = panelVisible ? "on" : "off";
		if (persist !== false) savePrefs();
		console.log(`[bili分类] 面板已${panelVisible ? "显示" : "隐藏"}`);
	}
	function refreshMenuCommand() {
		try {
			if (typeof GM_unregisterMenuCommand === "function") {
				if (menuId != null) { GM_unregisterMenuCommand(menuId); menuId = null; }
				if (tagMenuId != null) { GM_unregisterMenuCommand(tagMenuId); tagMenuId = null; }
			}
			if (typeof GM_registerMenuCommand === "function") {
				menuId = GM_registerMenuCommand(
					panelVisible ? "隐藏右下角分类过滤面板" : "显示右下角分类过滤面板",
					() => { setPanelVisible(!panelVisible); refreshMenuCommand(); }
				);
				tagMenuId = GM_registerMenuCommand(
					CATEGORY_TAG.enabled ? "隐藏首页分类标签" : "显示首页分类标签",
					() => { setCategoryTagEnabled(!CATEGORY_TAG.enabled); refreshMenuCommand(); }
				);
				document.documentElement.dataset.biliFilterMenu = "ok"; // 可观测钩子：菜单注册成功
			}
		} catch (e) {
			console.log("[bili分类] 菜单注册失败", e);
		}
	}

	/** ---------- 启动 ---------- */
	console.log("[bili分类] v4.1.0 已启用：全部分区骨架 + 中文名双写 + 预热缓存 + 首页分类标签 + 暴力猴菜单");
	loadPrefs();
	loadCache();
	installCompactCss();
	installTagCss();
	installSourceFilter();
	installDomCleaner();
	installPanel();
	refreshMenuCommand();
})();
