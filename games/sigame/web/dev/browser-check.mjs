// Loads the built Showbase client (dist/) in headless Chrome against dev/stub-session.js.
// Serves dist/ from 127.0.0.1 with the Content-Security-Policy the Showbase Host serves, takes screenshots
// of the player view and the OBS overlay, and reports console errors, page errors, CSP problems,
// requests to other origins and every send/say/join/leave the stub received.
//
// Usage: node dev/browser-check.mjs <screenshot directory>
// Uses playwright-core from the Showbase repository root and the installed Google Chrome.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const distRoot = path.join(webRoot, 'dist');
const repoRoot = path.resolve(webRoot, '..', '..', '..');
const shotDir = path.resolve(process.argv[2] || path.join(webRoot, 'dev', 'screenshots'));
const require = createRequire(path.join(repoRoot, 'package.json'));
const { chromium } = require('playwright-core');

const types = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.ico': 'image/x-icon',
	'.mp3': 'audio/mpeg',
	'.ttf': 'font/ttf',
	'.otf': 'font/otf',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.eot': 'application/vnd.ms-fontobject',
	'.txt': 'text/plain; charset=utf-8',
};

// The policy the Showbase Host serves room pages with
const contentSecurityPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; "
	+ "img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' blob:; base-uri 'none'; "
	+ "frame-ancestors 'none'; form-action 'none'";

const served = [];

const server = http.createServer((req, res) => {
	const url = new URL(req.url, 'http://127.0.0.1');
	let file = decodeURIComponent(url.pathname);

	if (file === '/' || file === '') {
		file = '/index.html';
	}

	const fullPath = file === '/sigame-session.js'
		? path.join(webRoot, 'dev', 'stub-session.js')
		: path.join(distRoot, path.normalize(file).replace(/^([/\\])+/, ''));

	if (!fullPath.startsWith(distRoot) && !fullPath.endsWith('stub-session.js')) {
		res.writeHead(403).end();
		return;
	}

	fs.readFile(fullPath, (error, data) => {
		served.push(`${error ? 404 : 200} ${file}`);

		if (error) {
			res.writeHead(404).end();
			return;
		}

		res.writeHead(200, {
			'Content-Type': types[path.extname(fullPath).toLowerCase()] || 'application/octet-stream',
			'Content-Security-Policy': contentSecurityPolicy,
			'Cache-Control': 'no-store',
		});

		res.end(data);
	});
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
fs.mkdirSync(shotDir, { recursive: true });

const report = { origin, contentSecurityPolicy, scenarios: {} };
const browser = await chromium.launch({ channel: 'chrome', headless: true });

async function watch(page, name) {
	const entry = { consoleErrors: [], consoleWarnings: [], pageErrors: [], cspViolations: [], externalRequests: [], requests: 0, stub: [] };
	report.scenarios[name] = entry;

	// Every CSP violation the page reports (also those Chrome does not print to the console)
	await page.exposeFunction('__showbaseCspViolation', violation => entry.cspViolations.push(violation));
	await page.addInitScript(() => {
		document.addEventListener('securitypolicyviolation', e => {
			window.__showbaseCspViolation({
				directive: e.effectiveDirective,
				blocked: e.blockedURI,
				source: e.sourceFile ? `${e.sourceFile}:${e.lineNumber}:${e.columnNumber}` : '',
				sample: e.sample,
			});
		});
	});

	page.on('console', message => {
		const text = message.text();

		if (message.type() === 'error') {
			entry.consoleErrors.push(text);
		} else if (message.type() === 'warning') {
			entry.consoleWarnings.push(text);
		} else if (text.startsWith('[stub] ')) {
			entry.stub.push(text.substring(7));
		}
	});

	page.on('pageerror', error => entry.pageErrors.push(String(error && error.message || error)));

	page.on('request', request => {
		entry.requests++;
		const url = request.url();

		if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:')) {
			entry.externalRequests.push(url);
		}
	});

	return entry;
}

const stubPhase = page => page.evaluate(() => window.__showbaseStub && window.__showbaseStub.phase());

async function waitPhase(page, phase) {
	await page.waitForFunction(p => window.__showbaseStub && window.__showbaseStub.phase() === p, phase, { timeout: 15000 });
}

async function shot(page, name) {
	const file = path.join(shotDir, `sionline-${name}.png`);
	await page.screenshot({ path: file });
	return file;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

try {
	// A. Player view: board, question, button, chat, reconnect, closed by organizer
	{
		const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'ru-RU' });
		const page = await context.newPage();
		const entry = await watch(page, 'player');
		await page.goto(`${origin}/index.html`);
		await page.waitForSelector('.gameMain', { timeout: 15000 });
		await waitPhase(page, 'table-shown');
		await pause(1500);
		entry.boardScreenshot = await shot(page, 'player-board');
		entry.boardCells = await page.locator('#table').innerText();

		await page.evaluate(() => window.__showbaseStub.playQuestion());
		await waitPhase(page, 'question-shown');
		await pause(1500);
		entry.questionScreenshot = await shot(page, 'player-question');
		entry.tableText = await page.locator('#table').innerText();

		const answerButton = page.locator('.playerButton.mainAction');
		entry.answerButtonVisible = await answerButton.isVisible();

		if (entry.answerButtonVisible) {
			await answerButton.click();
			await pause(300);
		}

		const chatInput = page.locator('input.gameInputBox');
		entry.chatInputVisible = await chatInput.isVisible();

		if (entry.chatInputVisible) {
			await chatInput.fill('Привет!');
			await chatInput.press('Enter');
			await pause(300);
		}

		// Emoji picker uses native emoji (no images from a CDN)
		await page.locator('.chatEmojiPickerButton').click();
		await pause(800);
		entry.emojiPickerOpen = await page.locator('.EmojiPickerReact').count() > 0;
		entry.emojiPickerScreenshot = await shot(page, 'player-emoji');
		await page.locator('.chatEmojiPickerButton').click();

		// Connection lost and back: the client must re-join and ask the engine for the state again
		await page.evaluate(() => window.__showbaseStub.setStatus('connecting', 'Связь с организатором потеряна'));
		await pause(500);
		entry.offlineScreenshot = await shot(page, 'player-reconnecting');
		entry.offlineTableText = await page.locator('#table').innerText();
		await page.evaluate(() => window.__showbaseStub.setStatus('online'));
		await pause(800);

		// Organizer closes the game
		await page.evaluate(() => window.__showbaseStub.close('Организатор закрыл игру'));
		await page.waitForSelector('.errorView', { timeout: 5000 });
		entry.closedText = await page.locator('.errorView').innerText();
		entry.closedScreenshot = await shot(page, 'player-closed');
		await page.locator('.errorView button', { hasText: 'Вернуться в Showbase' }).click();
		await pause(300);
		entry.stubLog = await page.evaluate(() => window.__showbaseStub.log.map(e => `${e.kind} ${JSON.stringify(e.text)}`));
		await context.close();
	}

	// B. Leaving through the room's exit menu
	{
		const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: 'ru-RU' });
		const page = await context.newPage();
		const entry = await watch(page, 'exit');
		await page.goto(`${origin}/index.html`);
		await waitPhase(page, 'table-shown');

		// Interface language: Russian by default, English available in the settings
		entry.languageBefore = await page.locator('input.gameInputBox').getAttribute('placeholder');
		await page.locator('.settingsButton').click();
		await page.locator('.languageArea').click();
		await page.locator('.languageMenu li', { hasText: 'English' }).click();
		await pause(300);
		entry.settingsTextAfter = (await page.locator('.settingsDialogBody').first().innerText()).split('\n').slice(0, 4).join(' | ');
		entry.savedCulture = await page.evaluate(() => { try { return JSON.parse(localStorage.getItem('SIOnline_State') || 'null')?.settings?.appSettings?.culture ?? null; } catch { return null; } });
		await page.keyboard.press('Escape');
		await page.locator('.dialog_closeButton:visible').first().click().catch(() => {});
		await pause(300);
		await page.reload();
		await waitPhase(page, 'table-shown');
		entry.languageAfterReload = await page.locator('input.gameInputBox').getAttribute('placeholder');

		// On wide screens the exit button is in the top-left game state panel, on narrow ones in the side controls
		await page.locator('button.welcomeExit:visible, button.exit:visible').first().click();
		await page.locator('#exitMenu li:visible').first().click();
		await pause(500);
		entry.stubLog = await page.evaluate(() => window.__showbaseStub.log.map(e => `${e.kind} ${JSON.stringify(e.text)}`));
		entry.roomStillShown = await page.locator('.gameMain').count() > 0;
		await context.close();
	}

	// C. OBS overlay at 1920x1080
	{
		const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'ru-RU' });
		const page = await context.newPage();
		const entry = await watch(page, 'overlay');
		await page.goto(`${origin}/index.html?view=overlay`);
		await page.waitForSelector('.showbaseOverlay', { timeout: 15000 });
		await waitPhase(page, 'table-shown');
		await pause(1500);
		entry.boardScreenshot = await shot(page, 'overlay-board');
		await page.evaluate(() => window.__showbaseStub.playQuestion());
		await waitPhase(page, 'question-shown');
		await pause(1500);
		entry.questionScreenshot = await shot(page, 'overlay-question');
		entry.visibleButtons = await page.locator('button:visible').count();
		entry.chatInputs = await page.locator('input.gameInputBox').count();
		entry.sidePanels = await page.locator('.game__mainArea, .gameSideView, .sidecontrol_buttons').count();
		entry.frame = await page.locator('.showbaseOverlay__frame').boundingBox();
		entry.background = await page.evaluate(() => getComputedStyle(document.querySelector('.showbaseOverlay')).backgroundColor);
		entry.stubLog = await page.evaluate(() => window.__showbaseStub.log.map(e => `${e.kind} ${JSON.stringify(e.text)}`));
		await context.close();
	}

	// D. Refused join
	{
		const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, locale: 'ru-RU' });
		const page = await context.newPage();
		const entry = await watch(page, 'joinFailed');
		await page.goto(`${origin}/index.html?join=fail`);
		await page.waitForSelector('.errorView', { timeout: 15000 });
		entry.errorText = await page.locator('.errorView').innerText();
		entry.screenshot = await shot(page, 'join-failed');
		await context.close();
	}
} catch (error) {
	report.failure = String(error && error.stack || error);
} finally {
	await browser.close();
	server.close();
}

report.notFound = served.filter(line => line.startsWith('404'));
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.failure ? 1 : 0;
