import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

const origin = process.argv[2];
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const out = resolve('.verify/p06-p09');
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'worklane-p06-p09-'));
const downloads = join(profile, 'downloads');
mkdirSync(downloads);
const chrome = spawn(process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ['--headless=new', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
const env = process.env;
const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const q = JSON.stringify;
let socket;
let checks = 0;
const errors = [];
const requests = [];
let checkpoint = 'launch';
try {
  const portFile = join(profile, 'DevToolsActivePort');
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await waitMs(100);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const [target] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(target.webSocketDebuggerUrl);
  const pending = new Map();
  let nextId = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const resolve = pending.get(message.id);
      pending.delete(message.id);
      resolve?.(message);
    } else if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    } else if (message.method === 'Network.requestWillBeSent') {
      const { url, postData } = message.params.request;
      if (url.includes('/api/')) requests.push({ url, postData });
    }
  };
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  async function send(method, params = {}) {
    const id = ++nextId;
    const message = await new Promise((resolve) => {
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'browser evaluation failed');
    return result.result.value;
  }
  async function wait(expression) {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (await evaluate(expression)) return;
      await waitMs(50);
    }
    throw new Error(`${checkpoint}: ${expression}\n${(await evaluate('document.body.innerText')).slice(-2800)}`);
  }
  async function check(expression) {
    await wait(expression);
    checks++;
  }
  async function click(expression) {
    await wait(`(() => {
      const el = ${expression};
      if (!el || el.disabled) return false;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })()`);
    const point = await evaluate(`(() => {
      const el = ${expression};
      if (!el || el.disabled) return null;
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = el.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    assert.ok(point, `${checkpoint}: ${expression}`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
  }
  const button = (text) => `[...document.querySelectorAll('button')].find(el => el.textContent.trim() === ${q(text)} && !el.disabled && el.getClientRects().length)`;
  const named = (text, root = 'document') => `(() => {
    const scope = ${root};
    if (!scope) return null;
    const matches = (label) => label?.textContent.replace('*', '').trim() === ${q(text)};
    const select = [...scope.querySelectorAll('[role=combobox]')].find(el =>
      el.getAttribute('aria-labelledby')?.split(' ').some(id => matches(document.getElementById(id))));
    const label = [...scope.querySelectorAll('label')].find(matches);
    return select ?? label?.control ?? label?.closest('.MuiFormControl-root')?.querySelector('[role=combobox],input');
  })()`;
  const dateField = (text) => `[...document.querySelectorAll('label')].find(el => el.textContent.trim() === ${q(text)})?.closest('.MuiPickersTextField-root')`;
  async function pickDate(label) {
    await click(`${dateField(label)}?.querySelector('[data-mui-picker-open-button]')`);
    const date = `[...document.querySelectorAll('button[data-timestamp]:not([disabled])')].find(el => el.getClientRects().length)`;
    await click(date);
    const ok = button('确定');
    if (await evaluate(`Boolean(${ok})`)) await click(ok);
  }
  async function select(label, option, root = 'document') {
    const field = named(label, root);
    await wait(`Boolean(${field})`);
    await wait(`!document.querySelector('[role=listbox]')`);
    await evaluate(`${field}.focus()`);
    await key('ArrowDown', 40);
    const item = `[...document.querySelectorAll('[role=option]')].find(el => el.textContent.trim() === ${q(option)})`;
    await wait(`Boolean(${item})`);
    await evaluate(`${item}.click()`);
  }
  async function key(key, code, modifiers = 0) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code, modifiers });
  }
  async function fill(expression, text) {
    await click(expression);
    await key('a', 65, 2);
    if (text.length) await send('Input.insertText', { text });
    else await key('Backspace', 8);
  }
  async function clickLink(path) {
    const link = `[...document.querySelectorAll('a')].find(el => el.getAttribute('href') === ${q(path)} && el.getClientRects().length)`;
    await click(link);
    await wait(`location.pathname === ${q(path)}`);
  }
  async function go(path, selector = 'main') {
    const url = origin + path;
    await send('Page.navigate', { url });
    await wait(`location.pathname === ${q(new URL(url).pathname)} && Boolean(document.querySelector(${q(selector)}))`);
  }
  async function device(width, height, mobile = false) {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  }
  async function screenshot(name) {
    const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(join(out, name + '.png'), Buffer.from(result.data, 'base64'));
  }
  async function login(cookie) {
    await send('Network.setCookie', { name: env.PLANS_COOKIE_NAME, value: cookie, url: origin });
  }
  const grid = 'document.querySelector("[role=grid]")';
  const projectGridFits = (reserved) => `(() => {
    const bounds = ${grid}?.closest('.MuiDataGrid-root')?.getBoundingClientRect();
    return bounds && Math.abs(bounds.height - (innerHeight - ${reserved})) < 2 &&
      document.querySelector('.MuiDataGrid-footerContainer')?.getBoundingClientRect().bottom <= innerHeight;
  })()`;
  const rows = `[...${grid}.querySelectorAll('[role=row][data-id]')]`;
  const gridShows = (text) => `${grid}?.innerText.includes(${q(text)})`;
  const bodyShows = (text) => `document.body.innerText.includes(${q(text)})`;
  const filterButton = `document.querySelector('button[aria-controls][aria-haspopup="dialog"]')`;
  const filterDialog = `document.getElementById(${filterButton}?.getAttribute('aria-controls'))`;
  const filterOpen = `${filterButton}?.getAttribute('aria-expanded') === 'true'`;
  const fieldset = (label) => `[...(${filterDialog}?.querySelectorAll('fieldset') ?? [])].find(
    el => el.querySelector('legend')?.textContent === ${q(label)}
  )`;
  const checkbox = (group, label) => named(label, fieldset(group));
  const planTopLayout = `(() => {
    const links = document.querySelector('nav[aria-label="计划统计"]');
    const cards = links?.previousElementSibling;
    const filters = links?.nextElementSibling;
    return cards?.innerText.includes('总体进度') && links.querySelectorAll('a').length === 2 &&
      filters.contains(${filterButton}) && cards.getBoundingClientRect().bottom <= links.getBoundingClientRect().top &&
      links.getBoundingClientRect().bottom <= filters.getBoundingClientRect().top;
  })()`;

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
  await device(1440, 1000);
  await login(env.PLANS_OWNER);

  checkpoint = 'projects auto query and cached name';
  await go('/projects');
  await check(`${gridShows('甲计划项目')} && ${gridShows('负责人')} && ${gridShows('我的角色')}`);
  await check(projectGridFits(250));
  await check(`${grid}.querySelector('[role=columnheader][data-field]').dataset.field === 'sequence'`);
  const typeText = (label) => `[...${grid}.querySelectorAll('[role=gridcell][data-field=kind]')]
    .some(cell => cell.textContent.trim() === ${q(label)} && !cell.querySelector('.MuiChip-root'))`;
  await check(typeText('有期限'));
  await check(`${filterButton}?.getAttribute('aria-expanded') === 'false'`);
  await click(filterButton);
  await click(checkbox('项目类型', '无期限'));
  await check(`${gridShows('持续支持项目')} && ${typeText('无期限')}`);
  await click(checkbox('项目类型', '有期限'));
  await check(`${gridShows('甲计划项目')} && ${checkbox('项目类型', '无期限')}?.checked && ${checkbox('项目类型', '有期限')}?.checked`);
  await click(button('重置'));
  await check(`${gridShows('甲计划项目')} && !${checkbox('项目类型', '有期限')}?.checked && !${checkbox('项目类型', '无期限')}?.checked`);
  await click(button('完成'));
  await check(`![...document.querySelectorAll('button')].some(el => el.textContent.trim() === '查询')`);
  await click(`document.querySelector('.MuiDataGrid-footerContainer button[data-mui-pagination-action="next"]')`);
  await check(`${rows}[0].querySelector('[data-field=sequence]').textContent.trim() === '21'`);
  await click(filterButton);
  await fill(named('项目名称'), '甲计划');
  await check(`${gridShows('甲计划项目')} && !${gridShows('乙只读项目')}`);
  await check(`${rows}[0].querySelector('[data-field=sequence]').textContent.trim() === '1'`);
  await click(button('完成'));
  await check(`!(${filterOpen}) && ${filterButton}.textContent.includes('1 项')`);
  await screenshot('projects-desktop');

  checkpoint = 'plan virtualization, hierarchy, export and navigation';
  await clickLink('/plans/personal');
  await check(`Number(${grid}?.getAttribute('aria-rowcount')) > 100`);
  const hasNoSelectionColumn = `!${grid}.querySelector('[data-field="__check__"]')`;
  await check(hasNoSelectionColumn);
  await check(planTopLayout);
  await click(filterButton);
  await click(checkbox('优先级', '低'));
  await click(checkbox('优先级', '紧急'));
  await check(`performance.getEntriesByType('resource').some(({ name }) =>
    name.includes('/plan-views/personal') && new URL(name).searchParams.getAll('priority').join(',') === '0,3'
  )`);
  await pickDate('截止（起）');
  await check(`performance.getEntriesByType('resource').some(({ name }) =>
    name.includes('/plan-views/personal') && new URL(name).searchParams.has('due_from')
  )`);
  await click(button('重置'));
  await wait(`document.activeElement === ${button('重置')}`);
  await key('Escape', 27);
  await check(`!(${filterOpen}) && document.activeElement === ${filterButton}`);
  await wait(`Number(${grid}?.getAttribute('aria-rowcount')) > 100 && !${grid}.querySelector('.MuiDataGrid-overlayWrapper')`);
  await evaluate(`(() => { const scroller = ${grid}.querySelector('.MuiDataGrid-virtualScroller'); scroller.scrollTop = scroller.scrollHeight; })()`);
  await check(`(() => {
    const ordinal = row => Number(row.querySelector('[data-field=sequence]')?.textContent.trim().split('.').at(-1));
    if (${rows}.some(row => ordinal(row) > 100)) return true;
    const scroller = ${grid}.querySelector('.MuiDataGrid-virtualScroller');
    scroller.scrollTop -= scroller.clientHeight / 2;
    return false;
  })()`);
  await evaluate(`${grid}.querySelector('.MuiDataGrid-virtualScroller').scrollTop = 0`);
  const quick = 'document.querySelector("input[role=searchbox]")';
  const searchButton = `[...document.querySelectorAll('[role=toolbar] button')].find(el => el.getAttribute('aria-controls') === ${quick}?.id)`;
  if (await evaluate(`${quick}?.tabIndex === -1`)) {
    await click(searchButton);
    await wait(`${quick}?.tabIndex !== -1`);
  }
  await evaluate(`${quick}.focus()`);
  await check(`document.activeElement === ${quick}`);
  await send('Input.insertText', { text: '专属叶子任务' });
  await check(`${quick}?.value === '专属叶子任务'`);
  await check(`${rows}.length === 4 && ${gridShows('层级母任务')} && ${gridShows('共享中间任务')}`);
  await check(`${rows}.map(row => row.querySelector('[data-field=sequence]').textContent.trim()).join(',') === '1,1.1,1.1.1,1.1.1.1'`);
  const nameHeader = `${grid}.querySelector('[role=columnheader][data-field=name]')`;
  await click(nameHeader);
  await check(`${nameHeader}.getAttribute('aria-sort') === 'ascending' && !location.search.includes('taskId')`);
  await click(`document.querySelector('[role=toolbar] button[aria-label="导出"]')`);
  const csvOption = `[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.includes('CSV'))`;
  await wait(`Boolean(${csvOption})`);
  await evaluate(`${csvOption}.click()`);
  for (let i = 0; i < 100 && !readdirSync(downloads).some((name) => name.endsWith('.csv')); i++) await waitMs(50);
  const csvFile = readdirSync(downloads).find((name) => name.endsWith('.csv'));
  assert.ok(csvFile, 'the grid exported a CSV');
  const csv = readFileSync(join(downloads, csvFile), 'utf8').trim();
  assert.match(csv, /甲计划项目[\s\S]*层级母任务[\s\S]*共享中间任务[\s\S]*专属叶子任务/);
  assert.doesNotMatch(csv, /分页任务|持续支持项目/);
  assert.deepEqual(csv.split(/\r?\n/).slice(1).map(line => line.split(',')[0].replaceAll('"', '')), ['1', '1.1', '1.1.1', '1.1.1.1']);
  checks++;
  await click(`${grid}.querySelector('[data-id="${env.PLANS_LEAF}"] [data-field=name]')`);
  await check(`new URLSearchParams(location.search).get('taskId') === ${q(env.PLANS_LEAF)}`);
  await check(`Boolean(document.querySelector('input[type=file]')) && Boolean(${button('上传附件')})`);
  await key('Escape', 27);
  await wait(`!location.search.includes('taskId')`);
  await screenshot('plan-desktop');

  await clickLink('/projects');
  await check(`${named('项目名称')}?.value === '甲计划' && ${gridShows('甲计划项目')} && !${gridShows('乙只读项目')}`);

  checkpoint = 'group scope, missing ancestors and account authorization';
  await go('/plans/group?groupId=' + env.PLANS_GROUP_A);
  await check(`${gridShows('共享中间任务')} && ${gridShows('专属叶子任务')} && !${gridShows('层级母任务')}`);
  await check(hasNoSelectionColumn);
  await check(planTopLayout);
  await check(`(() => {
    const middle = ${grid}.querySelector('[data-id="${env.PLANS_MIDDLE}"] [data-field=sequence]')?.textContent.trim();
    const leaf = ${grid}.querySelector('[data-id="${env.PLANS_LEAF}"] [data-field=sequence]')?.textContent.trim();
    return /^[0-9]+[.]1$/.test(middle) && leaf === middle + '.1';
  })()`);
  await click(filterButton);
  await click(checkbox('项目类型', '无期限'));
  await check(`${gridShows('持续支持项目')} && !${gridShows('甲计划项目')}`);
  await click(checkbox('项目类型', '有期限'));
  await check(`${gridShows('甲计划项目')} && ${checkbox('项目类型', '无期限')}?.checked`);
  await click(checkbox('项目类型', '有期限'));
  await check(`!${gridShows('甲计划项目')}`);
  await select('工作组', 'B 独立工作组');
  await check(`${gridShows('独立组内议题')} && !${gridShows('持续支持项目')}`);
  await select('工作组', 'A 验收工作组');
  await check(`${gridShows('持续支持项目')} && !${gridShows('甲计划项目')}`);
  await click(button('完成'));

  checkpoint = 'editable and readonly project attachments';
  await login(env.PLANS_GUEST);
  await go('/projects');
  await check(`${named('项目名称')}?.value === '' && ${gridShows('乙只读项目')}`);
  await go('/projects/' + env.PLANS_R);
  await check(`[...document.querySelectorAll('button')].some(el => el.textContent.trim() === '上传附件' && el.disabled)`);
  await go('/projects/' + env.PLANS_P);
  await check(`Boolean(${button('上传附件')})`);
  await go('/plans/group?groupId=' + env.PLANS_GROUP_A + '&taskId=' + env.PLANS_LEAF);
  await check(`Boolean(${button('上传附件')})`);

  checkpoint = 'open-ended project chart and lifecycle controls';
  await login(env.PLANS_OWNER);
  const projectBar = (name) => `[...document.querySelectorAll('button[aria-label="打开项目 ${name}"]')].find(el => el.textContent.includes('无期限'))`;
  const alignedToStart = (selector, date) => `(() => {
    const bar = ${selector};
    const axis = bar?.closest('[data-gantt-scroll]').querySelector('[data-gantt-axis]');
    const tick = axis?.querySelector('[data-gantt-date="' + ${q(date)} + '"]');
    if (!tick) return false;
    const bounds = bar.getBoundingClientRect();
    return Math.abs(bounds.left - tick.getBoundingClientRect().left) < 1
      && Math.abs(bounds.right - bar.parentElement.getBoundingClientRect().right) < 1;
  })()`;
  const supportProjectBar = projectBar('持续支持项目');
  const openProjectStartsOn = alignedToStart(supportProjectBar, '2026-10-12');
  const axisDays = 'document.querySelectorAll("[data-gantt-axis] [data-gantt-date]")';
  const partialWeekFits = `(() => {
    const [first, monday] = ${axisDays};
    if (first?.dataset.ganttDate !== '2026-10-03' || monday?.dataset.ganttDate !== '2026-10-05') return false;
    return Math.abs(first.getBoundingClientRect().right - monday.getBoundingClientRect().left) < 1 &&
      first.title === '2026-10-03' && first.textContent === '' && monday.textContent === '10/5';
  })()`;
  await go('/gantt?projectId=' + env.PLANS_OPEN_ENDED);
  await check(`${bodyShows('无期限 · 未开始')} && ${bodyShows('总体进度不适用')}`);
  await click(button('周'));
  await check(partialWeekFits);
  await click(button('日'));
  await check(openProjectStartsOn);
  await screenshot('open-ended-gantt-desktop');
  const previewClose = 'button[aria-label="关闭进度预览"]';
  const preview = `document.querySelector('${previewClose}')?.closest('[role=dialog]')`;
  const fullscreenButton = (label) => `document.querySelector('button[aria-label="${label}"]')`;
  const openPreviewTask = `${preview}?.querySelector('[aria-label="打开任务 支持项目当前事项"]')`;
  const taskDrawerFits = (top) => `(() => {
    const rect = ${fullscreenButton('关闭任务详情')}?.closest('.MuiDrawer-paper')?.getBoundingClientRect();
    return rect && Math.abs(rect.top - ${top}) < 1 && Math.abs(rect.bottom - innerHeight) < 1;
  })()`;
  const previewFullViewport = `(() => {
    const rect = ${preview}?.getBoundingClientRect();
    return rect && Math.abs(rect.width - innerWidth) < 2 && Math.abs(rect.height - innerHeight) < 2;
  })()`;
  await click(button('预览视图'));
  await check(`${preview}?.querySelector('h2').textContent === '持续支持项目' &&
    ${preview}.querySelector('button[aria-pressed="true"]').textContent === '日' &&
    document.querySelectorAll('[data-gantt-scroll]').length === 1`);
  await click(openPreviewTask);
  await check(taskDrawerFits(0));
  await click(fullscreenButton('关闭任务详情'));
  await send('Page.bringToFront');
  await click(fullscreenButton('全屏'));
  await check(`document.fullscreenElement === document.documentElement && ${previewFullViewport}`);
  await wait(`getComputedStyle(${preview}.parentElement).opacity === '1'`);
  await screenshot('gantt-preview-desktop-fullscreen');
  const previewEditSwitch = `${preview}?.querySelector('[role="switch"]')`;
  await click(previewEditSwitch);
  await click(`${preview}?.querySelector('button[aria-label="编辑进度 支持项目当前事项"]')`);
  await check(`Boolean(document.querySelector('#gantt-edit-title')) && document.fullscreenElement === document.documentElement`);
  await click(button('取消'));
  await click(openPreviewTask);
  await check(`new URLSearchParams(location.search).get('taskId') === ${q(env.PLANS_OPEN_TASK)} &&
    document.fullscreenElement === document.documentElement`);
  await check(taskDrawerFits(0));
  await click(fullscreenButton('关闭任务详情'));
  await click(fullscreenButton('退出全屏'));
  await check(`!document.fullscreenElement && Boolean(${preview}) && !(${previewFullViewport})`);
  await click(`document.querySelector('${previewClose}')`);
  await check(`!${preview} && new URLSearchParams(location.search).get('scale') === 'day' &&
    document.activeElement === ${button('预览视图')}`);

  const ganttOwnerId = await evaluate('fetch("/api/v1/auth/me").then(r => r.json()).then(r => r.data.id)');
  await go('/gantt?view=members&groupId=' + env.PLANS_GROUP_A + '&memberId=' + ganttOwnerId);
  await click(button('预览视图'));
  await check(`${preview}?.querySelector('h2').textContent === 'A 验收工作组 / p06_p09_owner' &&
    ${preview}.querySelector('[data-gantt-scroll]').textContent.includes('共享中间任务')`);
  await key('Escape', 27);
  await check(`!${preview}`);

  await go('/gantt?projectId=' + env.PLANS_OPEN_ENDED);
  await wait(`Boolean(${named('项目')} && ${named('项目名称')})`);
  await check(`Boolean((${named('项目')}).compareDocumentPosition(${named('项目名称')}) & Node.DOCUMENT_POSITION_FOLLOWING)`);
  await fill(named('项目名称'), '持续支持');
  await check(`new URLSearchParams(location.search).get('projectName') === '持续支持'`);
  await click(button('重置'));
  await check(`!${named('项目名称')}?.value && !new URLSearchParams(location.search).has('projectId')`);
  await go('/gantt?projectId=' + env.PLANS_EMPTY);
  await check(bodyShows('未排期支持项目'));
  await click(button('日'));
  await check(`${axisDays}.length === 35 && !${projectBar('未排期支持项目')}`);
  await go('/projects/' + env.PLANS_OPEN_ENDED + '?taskId=' + env.PLANS_OPEN_TASK);
  await check(taskDrawerFits(64));
  const taskEdit = `[...document.querySelectorAll('.MuiDrawer-paper button')].find(el => el.textContent.trim() === '编辑' && !el.disabled)`;
  await wait(`Boolean(${taskEdit})`);
  await evaluate(`${taskEdit}.click()`);
  const progressInput = 'document.querySelector(".MuiDialog-paper input[type=range]")';
  await wait(`Boolean(${progressInput})`);
  await evaluate(`${progressInput}.focus()`);
  await key('End', 35);
  await click(button('保存'));
  await check(bodyShows('任务已保存'));
  await wait(`!document.querySelector('.MuiDialog-paper')`);
  await click(`document.querySelector('button[aria-label="关闭任务详情"]')`);
  await check(`!location.search.includes('taskId') && Boolean(${button('新建任务')}) &&
    [...document.querySelectorAll('main .MuiChip-root')].some(el => el.textContent.trim() === '已完成' && !el.closest('[role=grid]'))`);
  await click(button('编辑'));
  const projectFormStatus = named('状态', `document.querySelector('.MuiDialog-paper')`);
  await check(`${bodyShows('状态随任务汇总更新。')} && (${projectFormStatus}?.getAttribute('aria-disabled') === 'true' || ${projectFormStatus}?.disabled)`);

  checkpoint = 'create and edit an open-ended task';
  const taskForm = 'document.querySelector(".MuiDialog-paper")';
  const newTaskButton = button('新建任务');
  await go('/projects/' + env.PLANS_P);
  await wait(`Boolean(${newTaskButton})`);
  await evaluate(`${newTaskButton}.click()`);
  await check(`${taskForm}?.innerText.includes('任务名称') && !${named('任务类型', taskForm)}`);
  await go('/projects/' + env.PLANS_OPEN_ENDED);
  await wait(`Boolean(${newTaskButton})`);
  await evaluate(`${newTaskButton}.click()`);
  await select('任务类型', '无期限');
  await check(`!${dateField('结束日期')} && !${named('上级任务')} && !${named('里程碑')}`);
  await fill(named('任务名称', taskForm), '日常维护事项');
  await pickDate('开始日期');
  await click(button('创建'));
  await check(`${gridShows('日常维护事项')} && ${gridShows('不适用')}`);
  const maintenanceRow = `${rows}.find(el => el.innerText.includes('日常维护事项'))`;
  const maintenanceID = await evaluate(`${maintenanceRow}.dataset.id`);
  await go('/projects/' + env.PLANS_OPEN_ENDED + '?taskId=' + maintenanceID);
  await click(taskEdit);
  await check(`Boolean(${named('状态')}) && !${progressInput} && !${dateField('结束日期')}`);
  await select('状态', '进行中', taskForm);
  await click(button('保存'));
  await check(`${fullscreenButton('关闭任务详情')}?.closest('.MuiDrawer-paper')?.innerText.includes('进行中')`);
  async function changeStartDate(resource, date) {
    const response = await evaluate(`(async () => {
      const url = ${q('/api/v1/' + resource)};
      const current = (await (await fetch(url)).json()).data;
      return (await fetch(url, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start_date: ${q(date)}, expected_updated_at: current.updated_at }),
      })).status;
    })()`);
    assert.equal(response, 200);
  }
  const maintenanceResource = 'tasks/' + maintenanceID;
  await changeStartDate(maintenanceResource, '2026-10-13');
  const maintenanceBar = `document.querySelector('[data-gantt-bar="' + ${q(maintenanceID)} + '"]')`;
  await go('/gantt?projectId=' + env.PLANS_OPEN_ENDED);
  await click(button('日'));
  await check(alignedToStart(maintenanceBar, '2026-10-13'));

  checkpoint = 'open-ended items outside the timeline';
  await changeStartDate(maintenanceResource, '2001-02-03');
  await changeStartDate('projects/' + env.PLANS_OPEN_ENDED, '2000-01-01');
  const clippedOpenBars = `${alignedToStart(supportProjectBar, '2026-10-07')} &&
    ${alignedToStart(maintenanceBar, '2026-10-07')} && ${axisDays}.length === 12`;
  await go('/gantt?projectId=' + env.PLANS_OPEN_ENDED);
  await click(button('日'));
  await check(clippedOpenBars);
  for (const [selector, date] of [[supportProjectBar, '2000-01-01'], [maintenanceBar, '2001-02-03']]) {
    const point = await evaluate(`(() => {
      const bar = ${selector};
      bar.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const bounds = bar.getBoundingClientRect();
      return {x: bounds.left + 20, y: bounds.top + bounds.height / 2};
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    await check(`[...document.querySelectorAll('[role=tooltip]')].some(el => el.textContent.includes(${q(date)}))`);
  }

  checkpoint = 'manual attachment filter drafts';
  await go('/attachments');
  await fill(named('文件名'), '浏览器验收');
  await click(button('查询'));
  await check(gridShows('浏览器验收.txt'));
  await fill(named('文件名'), '保留草稿');
  await clickLink('/projects');
  await clickLink('/attachments');
  await check(`${named('文件名')}?.value === '保留草稿' && ${gridShows('浏览器验收.txt')}`);

  checkpoint = 'manual reminder filter drafts and applied conditions';
  await go('/reminders');
  await fill(named('任务编号'), env.PLANS_LEAF);
  await select('状态（当前页）', '待发送');
  await click(button('查询'));
  await check(bodyShows('状态筛选仅作用于'));
  await fill(named('任务编号'), env.PLANS_MIDDLE);
  await select('状态（当前页）', '全部状态');
  await clickLink('/projects');
  await wait(`Boolean(${filterButton})`);
  await evaluate('performance.clearResourceTimings()');
  await clickLink('/reminders');
  await check(`${named('任务编号')}?.value === ${q(env.PLANS_MIDDLE)} && ${bodyShows('状态筛选仅作用于')}`);
  await check(`performance.getEntriesByType('resource').some(entry => {
    const url = new URL(entry.name);
    return url.pathname.endsWith('/api/v1/reminders') && url.searchParams.get('task_id') === ${q(env.PLANS_LEAF)};
  })`);

  checkpoint = 'statistics automatic periods, reset and history';
  await go('/statistics/reports?scope=self');
  await check(`document.querySelectorAll('.report-sheet').length === 4`);
  await check(`![...document.querySelectorAll('button')].some(el => el.textContent.trim() === '应用')`);
  await click(button('上周'));
  await check(`new URLSearchParams(location.search).has('from') && document.querySelectorAll('.report-sheet').length === 4`);
  const appliedPeriod = await evaluate('new URLSearchParams(location.search).get("from")');
  await click(button('本月'));
  await check(`new URLSearchParams(location.search).get('bucket') === 'week'`);
  await evaluate('history.back()');
  await check(`new URLSearchParams(location.search).get('from') === ${q(appliedPeriod)} && document.querySelectorAll('.report-sheet').length === 4`);
  await click(button('重置'));
  await check(`!new URLSearchParams(location.search).has('from') && !new URLSearchParams(location.search).has('scope')`);
  await go('/statistics/overview?scope=self');
  await check(bodyShows('未来14天到期安排'));
  await check(`![...document.querySelectorAll('button')].some(el => el.textContent.trim() === '应用')`);
  await pickDate('截止（起）');
  await check(`Boolean(new URLSearchParams(location.search).get('dueFrom'))`);
  const clearStart = `${dateField('截止（起）')}?.querySelector('button.clearButton')`;
  await wait(`Boolean(${clearStart})`);
  await evaluate(`${clearStart}.click()`);
  await check(`new URLSearchParams(location.search).get('dueFrom') === ''`);

  checkpoint = '390px horizontal overflow and brand sizes';
  await device(390, 844, true);
  await go('/projects');
  await check(projectGridFits(280));
  await screenshot('projects-mobile');
  await go('/plans/personal');
  await check(`Boolean(${grid}) && ${hasNoSelectionColumn} && document.documentElement.scrollWidth <= innerWidth`);
  await check(planTopLayout);
  await check(`${grid}.querySelector('.MuiDataGrid-virtualScroller').scrollWidth > ${grid}.querySelector('.MuiDataGrid-virtualScroller').clientWidth`);
  await screenshot('plan-mobile');
  await click(filterButton);
  await check(`Math.abs(${filterDialog}.getBoundingClientRect().left) < 1 && ${filterDialog}.getBoundingClientRect().right <= innerWidth + 1`);
  await screenshot('plan-filters-mobile');
  await click(button('完成'));
  await evaluate(`${grid}.scrollIntoView({ block: 'center' })`);
  await screenshot('plan-table-mobile');
  await go('/plans/group?groupId=' + env.PLANS_GROUP_A);
  await check(`${planTopLayout} && Boolean(${grid}) && ${hasNoSelectionColumn} && ${filterButton}.parentElement.textContent.includes('A 验收工作组')`);
  await screenshot('group-plan-mobile');
  await go('/gantt?projectId=' + env.PLANS_OPEN_ENDED);
  await check(`document.documentElement.scrollWidth <= innerWidth && Boolean(${named('项目名称')})`);
  await click(button('周'));
  await check(partialWeekFits);
  await click(button('日'));
  await check(clippedOpenBars);
  await screenshot('gantt-mobile');
  await evaluate(`document.querySelector('[data-gantt-scroll]').scrollLeft = 80`);
  await check(clippedOpenBars);
  await click(button('预览视图'));
  await check(`${preview}?.querySelector('[data-gantt-scroll]')?.scrollLeft === 80`);
  await evaluate(`document.documentElement.requestFullscreen = () => Promise.reject(new Error('Fullscreen denied'))`);
  await click(fullscreenButton('全屏'));
  await check(`!document.fullscreenElement && ${previewFullViewport}`);
  await click(openPreviewTask);
  await check(taskDrawerFits(0));
  await click(fullscreenButton('关闭任务详情'));
  await screenshot('gantt-preview-mobile');
  await click(fullscreenButton('退出全屏'));
  await click(`document.querySelector('${previewClose}')`);
  await check(`!${preview} && document.querySelector('[data-gantt-scroll]').scrollLeft === 80`);
  const ownerId = await evaluate('fetch("/api/v1/auth/me").then(r => r.json()).then(r => r.data.id)');
  const cachePrefix = `worklane:top-filters:${ownerId}:`;
  await check(`Object.keys(sessionStorage).some(key => key.startsWith(${q(cachePrefix)}))`);
  await click(`document.querySelector('[aria-label="打开账号菜单"]')`);
  await click(`[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent.trim() === '退出登录')`);
  await check(`location.pathname === '/login' && !Object.keys(sessionStorage).some(key => key.startsWith(${q(cachePrefix)}))`);
  for (const [path, name] of [['/login', 'login'], ['/register', 'register'], ['/forgot-password', 'forgot-password'], ['/reset-password', 'password-reset']]) {
    await go(path, 'img');
    await check(`[...document.querySelectorAll('img')].some(el => el.src.includes('worklane-mark') && el.getBoundingClientRect().height === 22)`);
    await check(`[...document.querySelectorAll('img')].some(el => el.src.includes('worklane-mark') && el.getBoundingClientRect().height === 30)`);
    await screenshot(name + '-mobile');
  }
  assert.deepEqual(errors, []);
  const result = { checks, apiRequests: requests.length, viewports: [1440, 390] };
  writeFileSync(join(out, 'browser.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(checkpoint, error.message);
  throw error;
} finally {
  socket?.close();
  chrome.kill();
  await waitMs(250);
  if (existsSync(profile)) {
    const resolved = realpathSync(profile);
    if (dirname(resolved) === realpathSync(tmpdir()) && basename(resolved).startsWith('worklane-p06-p09-')) {
      rmSync(resolved, { recursive: true, force: true, maxRetries: 2 });
    }
  }
}
