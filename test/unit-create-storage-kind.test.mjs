import assert from 'assert/strict'
import fs from 'fs'
import path from 'path'
import { isWindows, cleanStorage } from './unit-setup.mjs'
import { importSrc } from './tools/srcDir.mjs'


//spec: sgud/rule/rulebook_io.md 之 R-STORAGE-01(createStorage依目前之種類處置)
//  C1 已是檔案者回existed; 不存在者建立而回created; 兩者不發error事件
//  C2 資料夾等非檔案者: 發出一次error事件並reject固定詞彙invalid opt.storage: must be a file or not exist, 不回顯路徑, 不建立檔案
//  C3 讀不到狀態者: 發出一次error事件並reject固定詞彙can not get state of opt.storage且帶code, 不當成不存在而建立
//  C4 上層資料夾不存在者維持由引擎回報之錯誤
//  C5 連結者以其所指之種類為準: 指向檔案回existed, 指向資料夾同C2, 所指不存在者視同不存在而建立, 讀不到所指者同C3


if (isWindows()) {
    describe('unit-create-storage-kind', function() {

        this.timeout(120000)

        let fd = path.resolve('./test/temp-create-storage-kind')
        let WOrmMdb = null

        before(async function() {
            cleanStorage(fd)
            fs.mkdirSync(path.join(fd, 'folder.mdb'), { recursive: true })
            fs.symlinkSync(path.join(fd, 'folder.mdb'), path.join(fd, 'link.mdb'), 'junction')
            fs.writeFileSync(path.join(fd, 'file.mdb'), 'x', 'utf8')
            WOrmMdb = (await importSrc('WOrmMdb.mjs')).default
        })

        after(function() {
            fs.unlinkSync(path.join(fd, 'link.mdb')) //先拆目錄連結再刪資料夾
            cleanStorage(fd)
        })

        let run = async (storage) => {
            let w = WOrmMdb({ url: 'mdb://:', storage })
            let evs = []
            w.on('error', (mode, data, msg) => {
                evs.push([mode, data, msg])
            })
            let r = { evs, res: null, err: null }
            try {
                r.res = await w.createStorage()
            }
            catch (err) {
                r.err = err
            }
            return r
        }

        it('C1 檔案existed, 不存在者created', async function() {
            assert.deepStrictEqual(await run(path.join(fd, 'file.mdb')), { evs: [], res: 'existed', err: null })
            assert.strictEqual(fs.readFileSync(path.join(fd, 'file.mdb'), 'utf8'), 'x')
            assert.deepStrictEqual(await run(path.join(fd, 'new.mdb')), { evs: [], res: 'created', err: null })
            assert.ok(fs.statSync(path.join(fd, 'new.mdb')).size > 0)
        })

        for (let nm of ['folder.mdb', 'link.mdb']) {
            it(`${nm === 'folder.mdb' ? 'C2 資料夾' : 'C5 指向資料夾之連結'}: 固定詞彙reject, error事件一次`, async function() {
                let msg = 'invalid opt.storage: must be a file or not exist'
                let r = await run(path.join(fd, nm))
                assert.strictEqual(r.res, null)
                assert.ok(r.err instanceof Error)
                assert.strictEqual(r.err.message, msg)
                assert.deepStrictEqual(r.evs, [['createStorage', null, msg]])
                assert.deepStrictEqual(fs.readdirSync(path.join(fd, 'folder.mdb')), [])
            })
        }

        it('C3 讀不到狀態: 固定詞彙reject且帶code, 不建立檔案', async function() {
            let fp = path.join(fd, 'denied.mdb')
            let ori = fs.lstatSync
            fs.lstatSync = (p, ...rest) => {
                if (path.resolve(String(p)) === fp) {
                    throw Object.assign(new Error(`EPERM: operation not permitted, lstat '${fp}'`), { code: 'EPERM' })
                }
                return ori.call(fs, p, ...rest)
            }
            let r = null
            try {
                r = await run(fp)
            }
            finally {
                fs.lstatSync = ori
            }
            let msg = 'can not get state of opt.storage'
            assert.strictEqual(r.err.message, msg)
            assert.strictEqual(r.err.code, 'EPERM')
            assert.deepStrictEqual(r.evs, [['createStorage', null, msg]])
            assert.ok(!fs.existsSync(fp))
        })

        //withStat, 指向檔案之連結須有權限方能建立, 故以真實之連結(目錄連結)配合替換其跟進後之狀態
        let withStat = async (fp, fun, fn) => {
            let ori = fs.statSync
            let n = 0
            fs.statSync = (p, ...rest) => {
                if (path.resolve(String(p)) === fp) {
                    n++
                    return fun()
                }
                return ori.call(fs, p, ...rest)
            }
            try {
                return { r: await fn(), n }
            }
            finally {
                fs.statSync = ori
            }
        }
        let fail = (code) => () => {
            throw Object.assign(new Error(`${code}: stat '${fd}'`), { code })
        }

        it('C5 指向檔案之連結: existed, 不發error事件', async function() {
            let fp = path.join(fd, 'link.mdb')
            let { r, n } = await withStat(fp, () => ({ isFile: () => true }), () => run(fp))
            assert.deepStrictEqual(r, { evs: [], res: 'existed', err: null })
            assert.ok(n > 0, '須跟進連結')
        })

        for (let code of ['ELOOP', 'EPERM']) {
            it(`C5 讀不到連結所指之狀態(${code}): 固定詞彙reject且帶code`, async function() {
                let fp = path.join(fd, 'link.mdb')
                let { r } = await withStat(fp, fail(code), () => run(fp))
                let msg = 'can not get state of opt.storage'
                assert.strictEqual(r.err.message, msg)
                assert.strictEqual(r.err.code, code)
                assert.deepStrictEqual(r.evs, [['createStorage', null, msg]])
            })
        }

        it('C5 懸空連結: 視同不存在而交由引擎建立, 不以固定詞彙拒絕', async function() {
            let fp = path.join(fd, 'dangling.mdb')
            fs.mkdirSync(path.join(fd, 'gone'))
            fs.symlinkSync(path.join(fd, 'gone'), fp, 'junction')
            fs.rmdirSync(path.join(fd, 'gone'))
            try {
                let r = await run(fp)
                //目錄連結處不能建立檔案, 故由引擎回報失敗; 指向檔案之懸空連結則於所指處建立
                assert.ok(r.err !== null && r.evs.length === 1)
                assert.ok(!/^(invalid opt\.storage|can not get state)/.test(r.evs[0][2]), r.evs[0][2])
            }
            finally {
                fs.unlinkSync(fp)
            }
        })

        it('C4 上層資料夾不存在: 由引擎回報之錯誤reject, 不建立資料夾', async function() {
            let r = await run(path.join(fd, 'none/new.mdb'))
            assert.strictEqual(r.res, null)
            assert.ok(r.err !== null && r.evs.length === 1)
            assert.ok(!fs.existsSync(path.join(fd, 'none')))
        })

    })
}
