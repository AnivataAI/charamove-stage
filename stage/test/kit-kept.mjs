// What 一句话生成整套 and 画一张 have drawn is paid for: closed or reloaded before it is on the stage, it is there again, and
// is not asked for again. The same picture put on the stage twice is kept once.
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openKit } from './kit-page.mjs'

let opened = {}
try {
  const { page, drawn, service, errors } = await openKit((more) => { opened = { ...opened, ...more } })
  const panel = page.locator('.widgets-panel'), kit = panel.locator('.kit-maker'), button = (name) => kit.getByRole('button', { name, exact: true })
  const images = (n) => page.waitForFunction((n) => document.querySelectorAll('.kit-sets img').length === n && [...document.querySelectorAll('.kit-sets img')].every((i) => i.naturalWidth > 0), n), idle = () => button('取消').waitFor({ state: 'detached' })
  const card = async (tab) => { await page.locator('.rail .tool', { hasText: '素材' }).click(); await panel.getByRole('tab', { name: tab, exact: true }).click() }
  const again = async (tab = '生成整套画面') => { await page.waitForTimeout(500); await page.reload({ waitUntil: 'networkidle' }); await card(tab) }
  const scenes = () => page.evaluate(() => window.__stage.store.project().scenes.length)
  const pictures = () => page.evaluate(() => new Promise((done, no) => { const open = indexedDB.open('livliv-stage'); open.onerror = () => no(open.error); open.onsuccess = () => { const all = open.result.transaction('assets').objectStore('assets').getAllKeys(); all.onsuccess = () => { open.result.close(); done(all.result.filter((k) => !String(k).startsWith('drawn:')).length) } } }))

  /** how many pictures drawn after a backdrop are in the kept set */
  const came = () => page.evaluate(() => new Promise((done, no) => { const open = indexedDB.open('livliv-stage'); open.onerror = () => no(open.error); open.onsuccess = () => { const set = open.result.transaction('assets').objectStore('assets').get('drawn:set'); set.onsuccess = () => { open.result.close(); done((set.result?.rests ?? []).flatMap(([, all]) => all).reduce((n, [, r]) => n + [r.wait, r.room, ...Object.values(r.sheets)].filter(Boolean).length, 0)) } } }))

  // three backdrops, one of them failed: the two there after a reload, and the one that failed can be drawn by itself
  await card('生成整套画面'); service.answer = (_, n) => n === 2 ? 500 : null
  await kit.getByRole('textbox').fill('粉色系的小卧室'); await button('先画 3 张样图').click(); await images(2); await idle()
  await again(); await images(2); assert.equal(drawn.length, 3)
  service.answer = () => null; await kit.getByRole('button', { name: /^重画样图/ }).click(); await images(3); await idle(); assert.equal(drawn.length, 4)

  // the rest given up half way: what had come is not drawn again
  let asked = 0; service.answer = () => ++asked > 3 ? new Promise(() => {}) : null
  await button('样图 1').click(); await button('用这张做整套').click(); for (let i = 0; i < 200 && asked < 6; i++) await page.waitForTimeout(50); assert.equal(asked, 6)
  // each is kept as it comes, the others still being drawn: on a slow machine only after the sheets before it are cut
  for (let i = 0; i < 400 && await came() < 3; i++) await page.waitForTimeout(50); assert.equal(await came(), 3)
  await again(); await images(3); const before = await scenes(), paid = drawn.length
  service.answer = () => null; await button('样图 1').click(); await button('用这张做整套').click(); await page.waitForFunction((n) => window.__stage.store.project().scenes.length === n + 6, before); await idle()
  assert.equal(drawn.length - paid, 3, 'only the three that had not come')

  // the same set once more, after a reload: nothing is drawn, and no picture is kept a second time
  const once = await pictures(); await again(); await images(3)
  await button('样图 1').click(); await button('用这张做整套').click(); await page.waitForFunction((n) => window.__stage.store.project().scenes.length === n + 12, before); await idle()
  assert.deepEqual([drawn.length - paid, await pictures()], [3, once])
  // one picture in two scenes: a scene removed and brought back, both still show it, also after a reload
  const both = await page.evaluate(() => { const { store } = window.__stage, all = store.project().scenes, [a, b] = [all.at(-6), all.at(-12)], key = a.items.find((i) => i.kind === 'image').asset; return { a: a.id, b: b.id, key, same: b.items.some((i) => i.asset === key) } }); assert.equal(both.same, true)
  const shows = (id) => page.evaluate(async ([id, key]) => { const item = window.__stage.store.project().scenes.find((s) => s.id === id)?.items.find((i) => i.asset === key); if (!item) return null; const im = new Image(); im.src = await (await import('/src/assets.tsx')).assetUrl(item.asset); await im.decode(); return im.naturalWidth > 0 }, [id, both.key])
  await page.evaluate((id) => window.__stage.store.removeScene(id), both.a); assert.deepEqual([await shows(both.a), await shows(both.b)], [null, true])
  await page.evaluate(() => window.__stage.store.undo()); assert.deepEqual([await shows(both.a), await shows(both.b)], [true, true]); await again(); assert.deepEqual([await shows(both.a), await shows(both.b)], [true, true])

  // one picture whose scene went while it was drawn: still to be put on the stage after a reload
  let release = () => {}, waits = false; service.answer = () => { waits = true; return new Promise((done) => { release = done }) }
  await panel.getByRole('tab', { name: '画一张图', exact: true }).click(); const maker = panel.locator('.picture-maker')
  await maker.locator('textarea').fill('夜里的海边小屋'); await maker.getByRole('button', { name: '画一张', exact: true }).click(); await maker.getByRole('button', { name: '取消', exact: true }).waitFor()
  for (let i = 0; i < 200 && !waits; i++) await page.waitForTimeout(50)
  assert.equal(await page.evaluate(async () => (await import('/src/leaving.ts')).drawing()), true, 'leaving now asks first')
  await page.evaluate(() => { const { store } = window.__stage; store.removeScene(store.get().id) }); release(null); const put = maker.getByRole('button', { name: '设为当前镜头的背景', exact: true }); await put.waitFor()
  assert.equal(await page.evaluate(async () => (await import('/src/leaving.ts')).drawing()), false)
  const all = drawn.length; await again('画一张图'); await put.click(); await page.waitForFunction(() => !!window.__stage.store.get().backgroundAsset); assert.equal(drawn.length, all)
  await again('画一张图'); await maker.getByRole('button', { name: '画一张', exact: true }).waitFor(); assert.equal(await put.count(), 0, 'put on the stage: no longer waiting')
  // only the last set is kept, however many are drawn; and one there is no room for is said
  const waiting = () => page.evaluate(() => new Promise((done) => { const open = indexedDB.open('livliv-stage'); open.onsuccess = () => { const all = open.result.transaction('assets').objectStore('assets').getAllKeys(); all.onsuccess = () => { open.result.close(); done(all.result.filter((k) => String(k).startsWith('drawn:')).length) } } }))
  service.answer = () => null; await panel.getByRole('tab', { name: '生成整套画面', exact: true }).click(); await images(3)
  await page.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (value, ...rest) { if (String(value?.key).startsWith('drawn:')) throw new DOMException('no room', 'QuotaExceededError'); return put.call(this, value, ...rest) } })
  await kit.getByRole('textbox').fill('夜里的小卧室'); await button('重新画三张').click(); await kit.getByText(/没能存进这台电脑/).waitFor(); await idle(); assert.equal(await waiting(), 2)
  assert.deepEqual(errors, []); console.log(JSON.stringify({ ok: true, drawn: drawn.length, pictures: once }))
} catch (error) { await opened.page?.screenshot({ path: join(tmpdir(), 'kit-kept-failed.png') }).catch(() => {}); throw error } finally { await opened.close?.() }
