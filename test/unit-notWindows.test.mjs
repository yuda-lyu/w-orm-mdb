import assert from 'assert'
import fs from 'fs'
import path from 'path'
import WOrmMdb from '../src/WOrmMdb.mjs'


//非Windows時, 各資料庫操作須先於取得connMDB.exe以固定訊息拒絕(README: Runs on Windows only)
//以改寫process.platform模擬非Windows(只在被測呼叫期間); 執行檔快取指向空資料夾且離線: 平台檢查若不存在或晚於取得執行檔, 會以E_OFFLINE_MISSING失敗, 不會下載也不會執行
describe('unit-notWindows', function() {
    this.timeout(60000)

    let fdt = path.resolve('test/_tmp/unit-notWindows')
    let fdCache = path.join(fdt, 'cache')
    let envKeys = ['W_BIN_CACHE', 'W_BIN_MIRROR', 'W_BIN_OFFLINE']
    let envOri = {}
    let msgNotWin = 'operating system is not windows'

    before(function() {
        fs.rmSync(fdt, { recursive: true, force: true })
        fs.mkdirSync(fdCache, { recursive: true })
        for (let k of envKeys) {
            envOri[k] = process.env[k]
            delete process.env[k]
        }
        process.env.W_BIN_CACHE = fdCache
        process.env.W_BIN_OFFLINE = '1'
    })

    after(function() {
        for (let k of envKeys) {
            if (envOri[k] === undefined) {
                delete process.env[k]
            }
            else {
                process.env[k] = envOri[k]
            }
        }
        fs.rmSync(fdt, { recursive: true, force: true })
    })

    //callAs, 於指定平台值下呼叫, 回傳{ msg, code }; 未拒絕時msg為'resolved'
    let callAs = async (platform, fun) => {
        let desc = Object.getOwnPropertyDescriptor(process, 'platform')
        Object.defineProperty(process, 'platform', { ...desc, value: platform })
        try {
            await fun()
            return { msg: 'resolved', code: '' }
        }
        catch (err) {
            return { msg: typeof err === 'string' ? err : err.message, code: err.code || '' }
        }
        finally {
            Object.defineProperty(process, 'platform', desc)
        }
    }

    let genWo = (url = 'mdb://:') => {
        let fpDb = path.join(fdt, 'data.mdb')
        fs.copyFileSync('./worm_def.mdb', fpDb)
        let wo = WOrmMdb({ url, storage: fpDb, db: 'worm', cl: 'users', fdModels: './models' })
        wo.on('error', () => {})
        return wo
    }

    let kpFun = {
        select: (wo) => wo.select({}),
        selectByPk: (wo) => wo.selectByPk('id-x'),
        insert: (wo) => wo.insert({ id: 'id-x', name: 'x', value: 1 }),
        insertBulk: (wo) => wo.insertBulk([{ id: 'id-x', name: 'x', value: 1 }]),
        save: (wo) => wo.save({ id: 'id-x', name: 'x', value: 1 }),
        del: (wo) => wo.del({ id: 'id-x' }),
        delAll: (wo) => wo.delAll(),
    }

    for (let name of Object.keys(kpFun)) {

        it(`${name}: 非Windows時以固定訊息拒絕, 不取得執行檔`, async function() {
            let wo = genWo()
            let r = await callAs('linux', () => kpFun[name](wo))
            assert.strictEqual(r.msg, msgNotWin)
            assert.deepStrictEqual(fs.readdirSync(fdCache), [])
        })

    }

    it('固定訊息原樣交出, 不因密碼與訊息內之字詞相同而被遮蔽', async function() {
        let r = await callAs('linux', () => genWo('mdb://peter:windows').select({}))
        assert.strictEqual(r.msg, msgNotWin)
    })

    it('Windows時照常進到取得執行檔(離線且快取為空而失敗, 不是平台訊息)', async function() {
        let r = await callAs('win32', () => genWo().select({}))
        assert.notStrictEqual(r.msg, 'resolved')
        assert.notStrictEqual(r.msg, msgNotWin)
    })

    it('ensureBins(預先取得執行檔)不受平台限制', async function() {
        let r = await callAs('linux', () => WOrmMdb.ensureBins())
        assert.strictEqual(r.code, 'E_OFFLINE_MISSING')
    })

})
